import Elk from 'elkjs/lib/elk.bundled.js';
import type { ElkNode } from 'elkjs/lib/elk-api.js';
import { layoutVersion, pathOrder } from '../../graph-schema/src/index.ts';
import type { Bounds, FullGraph, GraphSnapshot, MapLayout } from '../../graph-schema/src/index.ts';

const moduleWidth = 680;
const moduleHeight = 450;
const spacing = 130;
const margin = 72;

function components(ids: string[], graph: GraphSnapshot) {
  const outgoing = new Map(ids.map(id => [id, new Set<string>()]));
  const incoming = new Map(ids.map(id => [id, new Set<string>()]));
  for (const edge of graph.aggregateEdges) {
    if (edge.kind === 'staticCall' || edge.kind === 'nativeBridge') continue;
    outgoing.get(edge.fromId)?.add(edge.toId);
    incoming.get(edge.toId)?.add(edge.fromId);
  }
  const visited = new Set<string>();
  const order: string[] = [];
  for (const id of ids) {
    if (visited.has(id)) continue;
    const stack = [{ id, done: false }];
    while (stack.length) {
      const item = stack.pop()!;
      if (item.done) { order.push(item.id); continue; }
      if (visited.has(item.id)) continue;
      visited.add(item.id);
      stack.push({ ...item, done: true });
      for (const next of [...outgoing.get(item.id) ?? []].sort(pathOrder).reverse()) {
        if (!visited.has(next)) stack.push({ id: next, done: false });
      }
    }
  }
  visited.clear();
  const result: string[][] = [];
  for (const id of order.reverse()) {
    if (visited.has(id)) continue;
    const cycle: string[] = [];
    const stack = [id];
    visited.add(id);
    while (stack.length) {
      const current = stack.pop()!;
      cycle.push(current);
      for (const next of incoming.get(current) ?? []) {
        if (visited.has(next)) continue;
        visited.add(next);
        stack.push(next);
      }
    }
    result.push(cycle.sort(pathOrder));
  }
  return result.sort((a, b) => pathOrder(a[0], b[0]));
}

function grid(box: Bounds, count: number, padding: number, top: number, gap: number, preferredAspect: number) {
  const columns = Math.min(count, Math.max(1, Math.ceil(Math.sqrt(count * preferredAspect))));
  const rows = Math.ceil(count / columns);
  const innerWidth = Math.max(1, box.width - padding * 2);
  const innerHeight = Math.max(1, box.height - top - padding);
  const stepX = innerWidth / columns;
  const stepY = innerHeight / rows;
  return Array.from({ length: count }, (_, i) => ({
    x: box.x + padding + i % columns * stepX + Math.min(gap / 2, stepX * .09),
    y: box.y + top + Math.floor(i / columns) * stepY + Math.min(gap / 2, stepY * .09),
    width: stepX - Math.min(gap, stepX * .18),
    height: stepY - Math.min(gap, stepY * .18),
  }));
}

export type LayoutOptions = { overviewLayout?: MapLayout };

export async function buildLayout(graph: GraphSnapshot, options: LayoutOptions = {}): Promise<MapLayout> {
  if (options.overviewLayout && graph.phase === 'full') return addDetails(graph, options.overviewLayout);
  const groups = components(graph.modules.map(module => module.id).sort(pathOrder), graph);
  const owner = new Map<string, string>();
  const size = new Map<string, number>();
  const children: ElkNode[] = groups.map(group => {
    const id = group[0];
    const columns = Math.ceil(Math.sqrt(group.length));
    size.set(id, columns);
    group.forEach(member => owner.set(member, id));
    return { id, width: columns * (moduleWidth + spacing) - spacing, height: Math.ceil(group.length / columns) * (moduleHeight + spacing) - spacing };
  });
  const pairs = new Map<string, { id: string; sources: string[]; targets: string[] }>();
  for (const edge of graph.aggregateEdges) {
    // Late static-call discovery must not move the first overview's modules.
    if (edge.kind === 'staticCall' || edge.kind === 'nativeBridge') continue;
    const source = owner.get(edge.fromId);
    const target = owner.get(edge.toId);
    if (!source || !target || source === target) continue;
    const id = source + ':' + target;
    pairs.set(id, { id, sources: [source], targets: [target] });
  }
  const result = await new Elk().layout<ElkNode>({
    id: 'atlas',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.padding': '[top=72,left=72,bottom=72,right=72]',
      'elk.spacing.nodeNode': String(spacing),
      'elk.layered.spacing.nodeNodeBetweenLayers': String(spacing + 70),
      'elk.spacing.componentComponent': String(spacing),
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.randomSeed': '1',
    },
    children,
    edges: [...pairs.values()].sort((a, b) => pathOrder(a.id, b.id)),
  });
  const located = new Map(result.children?.map(node => [node.id, node]));
  const boxes = new Map<string, Bounds>();
  for (const group of groups) {
    const location = located.get(group[0])!;
    const columns = size.get(group[0])!;
    group.forEach((id, i) => {
      boxes.set(id, { x: (location.x ?? margin) + i % columns * (moduleWidth + spacing),
        y: (location.y ?? margin) + Math.floor(i / columns) * (moduleHeight + spacing), width: moduleWidth, height: moduleHeight });
    });
  }
  const overview: MapLayout = {
    snapshotId: graph.snapshotId, layoutVersion,
    bounds: { x: 0, y: 0, width: Math.max(400, result.width ?? 0), height: Math.max(280, result.height ?? 0) },
    modules: graph.modules.map(module => ({ ...module, bounds: boxes.get(module.id)! })),
    files: [], symbolBounds: {},
  };
  return graph.phase === 'full' ? addDetails(graph, overview) : overview;
}

function addDetails(graph: FullGraph, overview: MapLayout): MapLayout {
  if (graph.snapshotId !== overview.snapshotId) throw new Error('Layout snapshot mismatch');
  const groups = new Map<string, FullGraph['files']>();
  for (const file of graph.files) {
    const group = groups.get(file.moduleId) ?? [];
    group.push(file);
    groups.set(file.moduleId, group);
  }
  const files = overview.modules.flatMap(module => {
    const members = (groups.get(module.id) ?? []).sort((a, b) => Number(b.entry) - Number(a.entry) || pathOrder(a.path, b.path));
    const boxes = grid(module.bounds, members.length, 22, 70, 18, 1.7);
    return members.map((file, i) => ({ ...file, bounds: boxes[i] }));
  });
  const declarations = new Map<string, FullGraph['symbols']>();
  for (const symbol of graph.symbols) {
    const group = declarations.get(symbol.fileId) ?? [];
    group.push(symbol);
    declarations.set(symbol.fileId, group);
  }
  const symbolBounds: MapLayout['symbolBounds'] = {};
  for (const file of files) {
    const symbols = (declarations.get(file.id) ?? []).sort((a, b) =>
      a.declaration.startLine - b.declaration.startLine || a.declaration.startColumn - b.declaration.startColumn || pathOrder(a.id, b.id));
    const padding = Math.min(8, file.bounds.width * .06, file.bounds.height * .06);
    const boxes = grid(file.bounds, symbols.length, padding, padding, 5, 1.65);
    symbols.forEach((symbol, i) => { symbolBounds[symbol.id] = boxes[i]; });
  }
  return { ...overview, files, symbolBounds };
}
