import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import type {
  Edge, EvidenceFile, FileDetail, FileNode, FullGraph, MapLayout, ModuleDetail, Overview, OverviewGraph,
  RelationDirection, RelationEndpoint, RelationItem, RelationKind, RelationsResponse,
  SearchItem, SearchResponse, SourceWindow, Symbol,
} from '../../../packages/graph-schema/src/index.ts';
import { pathOrder } from '../../../packages/graph-schema/src/index.ts';
import { planTour } from '../../../packages/tour/src/index.ts';
import { AtlasError, errorInfo } from './errors.ts';
import type { Input } from './input.ts';

const maxSourceBytes = 32 * 1024;
const idPattern = /^[a-z][a-z\d-]{0,127}$/i;
const relationKinds = new Set<RelationKind>(['staticCall', 'nativeBridge']);
const relationDirections = new Set<RelationDirection>(['in', 'out', 'both']);
const short = (path: string) => path.split('/').at(-1) ?? path;
const contentTypes: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};

function headerValues(request: IncomingMessage, name: string) {
  const values: string[] = [];
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    if (request.rawHeaders[i].toLowerCase() === name) values.push(request.rawHeaders[i + 1]);
  }
  return values;
}

function send(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function append<T>(index: Map<string, T[]>, key: string, item: T) {
  const entries = index.get(key);
  if (entries) entries.push(item);
  else index.set(key, [item]);
}

function parseIntParam(params: URLSearchParams, name: string, fallback: number, min: number, max: number) {
  const values = params.getAll(name);
  if (values.length > 1) throw new AtlasError('INVALID_PARAMETER', `Duplicate ${name} parameter`);
  if (values.length === 0) return fallback;
  const raw = values[0];
  if (!/^\d{1,10}$/.test(raw)) throw new AtlasError('INVALID_PARAMETER', `Invalid ${name} parameter`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new AtlasError('INVALID_PARAMETER', `${name} must be between ${min} and ${max}`);
  }
  return value;
}

type SearchEntry = {
  item: SearchItem;
  nameLower: string;
  qualLower?: string;
  pathLower: string;
};

function buildIndex(graph: FullGraph, layout: MapLayout) {
  const files = new Map(layout.files.map(file => {
    const change = graph.changes?.files[file.path];
    return [file.id, { ...file, heat: change && change.added + change.deleted } as FileNode];
  }));
  const moduleFiles = new Map<string, FileNode[]>();
  for (const file of files.values()) append(moduleFiles, file.moduleId, file);
  const symbols = new Map(graph.symbols.map(symbol => [symbol.id, symbol]));
  const fileSymbols = new Map<string, Symbol[]>();
  for (const symbol of symbols.values()) append(fileSymbols, symbol.fileId, symbol);
  const fileEdges = new Map<string, Edge[]>();
  const moduleEdges = new Map<string, Edge[]>();
  const relationsIn = new Map<string, RelationItem[]>();
  const relationsOut = new Map<string, RelationItem[]>();

  const endpoint = (id: string): RelationEndpoint | undefined => {
    const symbol = symbols.get(id);
    if (symbol) {
      const file = files.get(symbol.fileId);
      return file ? { kind: 'symbol', entityId: symbol.id, fileId: symbol.fileId, name: symbol.qualifiedName, path: file.path, declaration: symbol.declaration } : undefined;
    }
    const file = files.get(id);
    return file ? { kind: 'file', entityId: file.id, fileId: file.id, name: short(file.path), path: file.path } : undefined;
  };

  for (const edge of graph.edges) {
    const from = files.get(symbols.get(edge.fromId)?.fileId ?? edge.fromId);
    const to = files.get(symbols.get(edge.toId)?.fileId ?? edge.toId);
    if (!from || !to) continue;
    append(fileEdges, from.id, edge);
    if (from.id !== to.id) append(fileEdges, to.id, edge);
    append(moduleEdges, from.moduleId, edge);
    if (from.moduleId !== to.moduleId) append(moduleEdges, to.moduleId, edge);
    if (edge.kind === 'staticCall' || edge.kind === 'nativeBridge') {
      const fromEnd = endpoint(edge.fromId);
      const toEnd = endpoint(edge.toId);
      if (fromEnd && toEnd) {
        const relation: RelationItem = { id: edge.id, kind: edge.kind, from: fromEnd, to: toEnd, locations: edge.locations };
        append(relationsOut, edge.fromId, relation);
        append(relationsIn, edge.toId, relation);
      }
    }
  }

  const searchEntries: SearchEntry[] = [];
  for (const symbol of symbols.values()) {
    const file = files.get(symbol.fileId);
    if (!file) continue;
    searchEntries.push({
      item: {
        kind: 'symbol', entityId: symbol.id, fileId: symbol.fileId,
        name: symbol.name, path: file.path, qualifiedName: symbol.qualifiedName,
        symbolKind: symbol.kind, declaration: symbol.declaration,
      },
      nameLower: symbol.name.toLowerCase(),
      qualLower: symbol.qualifiedName.toLowerCase(),
      pathLower: file.path.toLowerCase(),
    });
  }
  for (const file of files.values()) {
    const name = short(file.path);
    searchEntries.push({
      item: { kind: 'file', entityId: file.id, fileId: file.id, name, path: file.path },
      nameLower: name.toLowerCase(),
      pathLower: file.path.toLowerCase(),
    });
  }

  return { files, moduleFiles, symbols, fileSymbols, fileEdges, moduleEdges, relationsIn, relationsOut, searchEntries };
}

function sourceWindow(text: string, filePath: string, target: number, input: Input, end?: number): SourceWindow {
  const lines = text.split(/\r\n?|\n|\u2028|\u2029/);
  if (target > lines.length || end && end > lines.length) throw new AtlasError('LINE_OUT_OF_RANGE', '源码行号超出文件范围。');
  const center = target - 1;
  let start = Math.max(0, Math.min(center - 59, lines.length - 120));
  let last = Math.min(start + 119, lines.length - 1);
  const sizes = lines.slice(start, last + 1).map(line => Buffer.byteLength(line) + 1);
  let total = sizes.reduce((sum, size) => sum + size, 0);
  const offset = start;
  while (total > maxSourceBytes && start < last) {
    if (last - center >= center - start) total -= sizes[last-- - offset];
    else total -= sizes[start++ - offset];
  }
  let window = lines.slice(start, last + 1).join('\n');
  if (total > maxSourceBytes) window = Buffer.from(window).subarray(0, maxSourceBytes - 4).toString('utf8') + '…';
  const { github, headSha } = input.repository;
  const suffix = end && end > target ? '-L' + end : '';
  const githubUrl = github && headSha ? github + '/blob/' + headSha + '/' + filePath.split('/').map(encodeURIComponent).join('/') + '#L' + target + suffix : undefined;
  return { path: filePath, startLine: start + 1, endLine: last + 1, line: target, text: window, githubUrl };
}

export async function createAtlasServer(staticRoot: string) {
  let input: Input | undefined;
  let overview: Overview | undefined;
  let full: FullGraph | undefined;
  let index: ReturnType<typeof buildIndex> | undefined;
  let layout: MapLayout | undefined;
  let evidence = new Map<string, EvidenceFile>();
  let tour: ReturnType<typeof planTour> | undefined;
  let state: 'loading' | 'overview-ready' | 'ready' | 'error' = 'loading';
  let stage = 'input';
  let progress = 0;
  let failure: ReturnType<typeof errorInfo> | undefined;
  let diagnostics: OverviewGraph['diagnostics'] = [];
  let origin = '';
  let host = '';

  async function route(req: IncomingMessage, res: ServerResponse) {
    const hosts = headerValues(req, 'host');
    const origins = headerValues(req, 'origin');
    if (hosts.length !== 1 || hosts[0] !== host || origins.length > 1 || origins.length === 1 && origins[0] !== origin) {
      throw new AtlasError('FORBIDDEN_ORIGIN', 'Request must use the published loopback origin', 403);
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new AtlasError('METHOD_NOT_ALLOWED', 'Only GET and HEAD are supported', 405);
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new AtlasError('INVALID_URL', 'Expected an origin-relative request path');
    const url = new URL(req.url, origin);
    const pathname = url.pathname;
    if (pathname === '/api/v1/status') {
      send(res, 200, { state, stage, progress, snapshotId: overview?.snapshotId, diagnosticCount: diagnostics.length, error: failure, ...(failure && { diagnostics }) });
      return;
    }

    const match = /^\/api\/v1\/snapshots\/([^/]+)\/(overview|modules|files|source|tour|search|relations)(?:\/([^/]+))?$/.exec(pathname);
    if (match) {
      const [, snapshotId, resource, entityId] = match;
      const needsEntity = resource === 'modules' || resource === 'files' || resource === 'source' || resource === 'relations';
      if (!idPattern.test(snapshotId) || needsEntity !== Boolean(entityId) || entityId && !idPattern.test(entityId)) {
        throw new AtlasError('INVALID_PARAMETER', 'Invalid snapshot or entity ID');
      }
      if (!overview) throw new AtlasError('OVERVIEW_PENDING', 'Overview is being generated', state === 'error' ? 500 : 503);
      if (snapshotId !== overview.snapshotId) throw new AtlasError('SNAPSHOT_EXPIRED', '快照已过期，请重新索引。', 409);
      if (resource === 'overview') { send(res, 200, overview); return; }
      const id = entityId!;
      const file = index?.files.get(id) ?? evidence.get(id);
      if (resource === 'source') {
        const raw = url.searchParams.getAll('line');
        const end = url.searchParams.getAll('end');
        if (raw.length > 1 || end.length > 1 || [...raw, ...end].some(value => !/^[1-9]\d{0,14}$/.test(value))) {
          throw new AtlasError('INVALID_LINE', 'Invalid source line');
        }
        const target = Number(raw[0] ?? 1), endLine = end.length ? Number(end[0]) : undefined;
        if (endLine && endLine < target) throw new AtlasError('INVALID_LINE', 'Invalid source line range');
        if (!file) throw new AtlasError('UNKNOWN_FILE', 'Unknown source file', 404);
        send(res, 200, sourceWindow(await input!.source(file.path), file.path, target, input!, endLine));
        return;
      }
      if (resource === 'files' && !file || resource === 'modules' && !overview.modules.some(module => module.id === id)) {
        throw new AtlasError('UNKNOWN_ENTITY', 'Unknown map entity', 404);
      }

      if (resource === 'search') {
        const queries = url.searchParams.getAll('q');
        if (queries.length !== 1) throw new AtlasError('INVALID_PARAMETER', 'Missing or duplicate search query');
        const q = queries[0].trim();
        if (q.length < 1 || q.length > 128) throw new AtlasError('INVALID_PARAMETER', 'Search query must be 1-128 characters');
        const limit = parseIntParam(url.searchParams, 'limit', 20, 1, 100);
        const offset = parseIntParam(url.searchParams, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
        if (!index || !full || !layout) {
          if (state === 'error') throw new AtlasError('DETAIL_FAILED', failure?.message ?? 'Detail generation failed', 500);
          throw new AtlasError('DETAIL_PENDING', 'Detail is being generated', 503);
        }
        const needle = q.toLowerCase();
        const scored: { score: number; item: SearchItem }[] = [];
        for (const entry of index.searchEntries) {
          let score = -1;
          if (entry.nameLower === needle || entry.qualLower === needle || entry.pathLower === needle) score = 0;
          else if (entry.nameLower.startsWith(needle) || entry.qualLower?.startsWith(needle)) score = 1;
          else if (entry.nameLower.includes(needle) || entry.qualLower?.includes(needle)) score = 2;
          else if (entry.pathLower.includes(needle)) score = 3;
          if (score >= 0) scored.push({ score, item: entry.item });
        }
        scored.sort((a, b) => a.score - b.score
          || (a.item.kind === b.item.kind ? 0 : a.item.kind === 'symbol' ? -1 : 1)
          || pathOrder(a.item.entityId, b.item.entityId));
        const items = scored.slice(offset, offset + limit).map(entry => entry.item);
        const nextOffset = offset + items.length < scored.length ? offset + items.length : null;
        const body: SearchResponse = { snapshotId: full.snapshotId, items, nextOffset };
        send(res, 200, body);
        return;
      }

      if (resource === 'relations') {
        const directions = url.searchParams.getAll('direction');
        if (directions.length > 1) throw new AtlasError('INVALID_PARAMETER', 'Duplicate direction parameter');
        const direction = (directions[0] ?? 'both') as RelationDirection;
        if (!relationDirections.has(direction)) throw new AtlasError('INVALID_PARAMETER', 'Invalid relation direction');
        const rawKinds = url.searchParams.getAll('kind');
        for (const kind of rawKinds) {
          if (!relationKinds.has(kind as RelationKind)) throw new AtlasError('INVALID_PARAMETER', 'Invalid relation kind');
        }
        const kinds = new Set(rawKinds as RelationKind[]);
        const limit = parseIntParam(url.searchParams, 'limit', 20, 1, 100);
        const offset = parseIntParam(url.searchParams, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
        if (!index || !full || !layout) {
          if (state === 'error') throw new AtlasError('DETAIL_FAILED', failure?.message ?? 'Detail generation failed', 500);
          throw new AtlasError('DETAIL_PENDING', 'Detail is being generated', 503);
        }
        if (!index.files.has(id) && !index.symbols.has(id)) {
          throw new AtlasError('UNKNOWN_ENTITY', 'Unknown map entity', 404);
        }
        const combined = new Map<string, RelationItem>();
        if (direction === 'in' || direction === 'both') {
          for (const item of index.relationsIn.get(id) ?? []) combined.set(item.id, item);
        }
        if (direction === 'out' || direction === 'both') {
          for (const item of index.relationsOut.get(id) ?? []) combined.set(item.id, item);
        }
        const filtered = [...combined.values()]
          .filter(item => kinds.size === 0 || kinds.has(item.kind))
          .sort((a, b) => pathOrder(a.id, b.id));
        const items = filtered.slice(offset, offset + limit);
        const nextOffset = offset + items.length < filtered.length ? offset + items.length : null;
        const body: RelationsResponse = { snapshotId: full.snapshotId, items, nextOffset };
        send(res, 200, body);
        return;
      }

      if (!index || !full || !layout) {
        if (state === 'error') throw new AtlasError('DETAIL_FAILED', failure?.message ?? 'Detail generation failed', 500);
        throw new AtlasError('DETAIL_PENDING', 'Detail is being generated', 503);
      }
      if (resource === 'tour') { send(res, 200, tour); return; }
      if (resource === 'modules') {
        const files = index.moduleFiles.get(id) ?? [];
        const edges = index.moduleEdges.get(id) ?? [];
        const symbolFiles: Record<string, string> = {};
        for (const edge of edges) {
          if (edge.kind !== 'staticCall' && edge.kind !== 'nativeBridge') continue;
          for (const endpoint of [edge.fromId, edge.toId]) {
            const fileId = index.symbols.get(endpoint)?.fileId;
            if (fileId) symbolFiles[endpoint] = fileId;
          }
        }
        const shard: ModuleDetail = { moduleId: id, files, edges, symbolFiles,
          entryFileIds: files.filter(file => file.entry).map(file => file.id),
          symbolFileIds: files.filter(file => index!.fileSymbols.has(file.id) || file.exportedSymbolIds.length).map(file => file.id) };
        send(res, 200, shard);
        return;
      }
      const current = index.files.get(id)!;
      const change = full.changes?.files[current.path];
      const symbols = (index.fileSymbols.get(id) ?? []).map(symbol => ({
        ...symbol, bounds: layout!.symbolBounds[symbol.id],
        heat: change?.symbolIds.includes(symbol.id) ? change.added + change.deleted : undefined,
      }));
      const edges = index.fileEdges.get(id) ?? [];
      const nativeTargets = new Set(edges.filter(edge => edge.kind === 'nativeBridge'
        && (index!.symbols.get(edge.fromId)?.fileId ?? edge.fromId) === id).map(edge => edge.toId));
      const nativeImplementations = [...nativeTargets].flatMap(target => {
        const symbol = index!.symbols.get(target);
        const file = symbol && index!.files.get(symbol.fileId);
        return symbol && file ? [{ ...symbol, path: file.path }] : [];
      });
      const shard: FileDetail = { file: current, edges, symbols, change,
        ...(nativeImplementations.length && { nativeImplementations }),
        exports: current.exportedSymbolIds.map(id => index!.symbols.get(id)!).filter(Boolean),
        symbolBounds: Object.fromEntries(symbols.map(symbol => [symbol.id, symbol.bounds])) };
      send(res, 200, shard);
      return;
    }
    if (pathname.startsWith('/api/')) throw new AtlasError('NOT_FOUND', 'Unknown API route', 404);

    const asset = /^\/assets\/([a-z0-9_.-]+)$/i.exec(pathname)?.[1];
    const type = asset && contentTypes[extname(asset)];
    if (pathname !== '/' && (!asset || !type)) throw new AtlasError('NOT_FOUND', 'Unknown asset', 404);
    const bytes = await readFile(pathname === '/' ? join(staticRoot, 'index.html') : join(staticRoot, 'assets', asset!))
      .catch(() => { throw new AtlasError('NOT_FOUND', 'Viewer asset is unavailable', 404); });
    res.writeHead(200, {
      'Content-Type': type || 'text/html; charset=utf-8',
      'Cache-Control': asset ? 'public, max-age=31536000, immutable' : 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  }

  const server = createServer((req, res) => {
    void route(req, res).catch(error => {
      if (!res.headersSent) send(res, error instanceof AtlasError ? error.status : 500, { error: errorInfo(error) });
      else res.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Unexpected listening socket');
  host = '127.0.0.1:' + address.port;
  origin = 'http://' + host;

  return {
    origin,
    get hasOverview() { return Boolean(overview); },
    progress(nextStage: string, nextProgress: number) {
      stage = nextStage;
      progress = nextProgress;
    },
    publishOverview(selectedInput: Input, graph: OverviewGraph, map: MapLayout, changeSummary?: Overview['changeSummary']) {
      input = selectedInput;
      overview = { snapshotId: graph.snapshotId, repository: graph.repository, comparison: graph.comparison,
        modules: map.modules, edges: graph.aggregateEdges, evidenceFiles: graph.evidenceFiles,
        initialViewport: map.bounds, layoutVersion: map.layoutVersion, changeSummary };
      evidence = new Map(graph.evidenceFiles.map(file => [file.id, file]));
      diagnostics = graph.diagnostics;
      state = 'overview-ready';
      stage = 'overview-ready';
      progress = .6;
    },
    publishFull(graph: FullGraph, map: MapLayout, preset?: unknown) {
      index = buildIndex(graph, map);
      tour = planTour(graph, map, preset);
      full = graph;
      layout = map;
      const bridges = graph.aggregateEdges.filter(edge => edge.kind === 'nativeBridge');
      if (overview && bridges.length) {
        for (const { fileId } of bridges.flatMap(edge => edge.locations)) {
          const file = index.files.get(fileId);
          if (file) evidence.set(fileId, { id: fileId, moduleId: file.moduleId, path: file.path });
        }
        overview = { ...overview, edges: [...overview.edges, ...bridges], evidenceFiles: [...evidence.values()] };
      }
      diagnostics = graph.diagnostics;
      state = 'ready';
      stage = 'ready';
      progress = 1;
    },
    fail(error: unknown) {
      failure = errorInfo(error);
      state = 'error';
      diagnostics = [...diagnostics, { severity: 'error', ...failure }];
    },
    close() {
      return new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
