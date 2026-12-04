import { center, pathOrder } from '../../graph-schema/src/index.ts';
import type { Bounds, Edge, FileDetail, ModuleDetail, Overview } from '../../graph-schema/src/index.ts';

export const thresholds = { fileIn: 1.98, fileOut: 1.62, symbolIn: 4.4, symbolOut: 3.6 };
export const maxZoom = 64;
export type Level = 'modules' | 'files' | 'symbols';
export type Point = { x: number; y: number };
export type Viewport = { width: number; height: number };
export type Camera = Point & { zoom: number; base: number; viewport: Viewport };
export type Selection = { id?: string; moduleId?: string; fileId?: string; edgeId?: string };
export type Detail = { modules: ReadonlyMap<string, ModuleDetail>; files: ReadonlyMap<string, FileDetail> };
export type SceneNode = {
  id: string;
  label: string;
  subtitle?: string;
  kind: 'module' | 'file' | 'symbol';
  bounds: Bounds;
  heat?: number;
  entry?: boolean;
  selected?: boolean;
};
export type SceneEdge = { edge: Edge; from: Point; to: Point; selected: boolean; dimmed: boolean; count?: number };
export type VisibleScene = { level: Level; requestedLevel: Level; nodes: SceneNode[]; regions: SceneNode[]; edges: SceneEdge[]; labels: Set<string> };

export function initialCamera(bounds: Bounds, viewport: Viewport): Camera {
  const availableWidth = Math.max(1, viewport.width - Math.min(80, viewport.width * .12));
  const availableHeight = Math.max(1, viewport.height - Math.min(80, viewport.height * .12));
  return { ...center(bounds), zoom: 1, base: Math.min(availableWidth / bounds.width, availableHeight / bounds.height), viewport };
}

export function fitZoom(camera: Camera, bounds: Bounds) {
  const { width, height } = camera.viewport;
  const padding = Math.min(64, width * .2, height * .2);
  return Math.min((width - padding * 2) / bounds.width, (height - padding * 2) / bounds.height) / camera.base;
}

export function focusCamera(camera: Camera, bounds: Bounds, level: Level): Camera {
  const minimum = level === 'symbols' ? thresholds.symbolIn : level === 'files' ? thresholds.fileIn : .55;
  const maximum = level === 'files' ? thresholds.symbolIn - .01 : maxZoom;
  return { ...camera, ...center(bounds), zoom: Math.min(maximum, Math.max(minimum, fitZoom(camera, bounds))) };
}

export function toScreen(camera: Camera, point: Point): Point {
  const scale = camera.base * camera.zoom;
  return { x: (point.x - camera.x) * scale + camera.viewport.width / 2, y: (point.y - camera.y) * scale + camera.viewport.height / 2 };
}

export function toWorld(camera: Camera, point: Point): Point {
  const scale = camera.base * camera.zoom;
  return { x: camera.x + (point.x - camera.viewport.width / 2) / scale, y: camera.y + (point.y - camera.viewport.height / 2) / scale };
}

export function zoomAt(camera: Camera, point: Point, factor: number): Camera {
  const before = toWorld(camera, point);
  const next = { ...camera, zoom: Math.min(maxZoom, Math.max(.55, camera.zoom * factor)) };
  const after = toWorld(next, point);
  return { ...next, x: next.x + before.x - after.x, y: next.y + before.y - after.y };
}

export function semanticLevel(zoom: number, previous: Level): Level {
  if (zoom >= thresholds.symbolIn || previous === 'symbols' && zoom >= thresholds.symbolOut) return 'symbols';
  if (zoom >= thresholds.fileIn || previous !== 'modules' && zoom >= thresholds.fileOut) return 'files';
  return 'modules';
}

function overlaps(a: Bounds, b: Bounds) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function focusedSymbolLabel(node: SceneNode, camera: Camera): Bounds | undefined {
  if (!node.selected || node.kind === 'module') return undefined;
  const scale = camera.base * camera.zoom;
  const width = Math.min(Math.max(52, node.label.length * 9.5 + 26), Math.max(52, Math.min(350, camera.viewport.width - 20)));
  if (node.bounds.width * scale >= width && node.bounds.height * scale >= 28) return undefined;
  const at = toScreen(camera, center(node.bounds));
  return { x: at.x - width / 2, y: at.y - 15, width, height: 30 };
}

function edgePoints(from: Bounds, to: Bounds, shift = 0) {
  const a = center(from), b = center(to);
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  const span = (box: Bounds) => Math.min(box.width / (2 * Math.abs(dx)), box.height / (2 * Math.abs(dy)), .49);
  const inset = (point: Point, t: number) => ({ x: point.x + dx * t - dy / length * shift, y: point.y + dy * t + dx / length * shift });
  return { from: inset(a, span(from)), to: inset(b, -span(to)) };
}

export function project(overview: Overview, detail: Detail, camera: Camera, selection: Selection, previous: Level): VisibleScene {
  const pixels = camera.base * camera.zoom;
  const origin = toWorld(camera, { x: 0, y: 0 });
  const view = { ...origin, width: camera.viewport.width / pixels, height: camera.viewport.height / pixels };
  const requestedLevel = semanticLevel(camera.zoom, previous);
  const modules: SceneNode[] = overview.modules.map(module => ({
    id: module.id, kind: 'module', bounds: module.bounds, label: module.name,
    subtitle: module.fileCount + ' 个文件', heat: overview.changeSummary?.modules[module.id],
    selected: module.id === selection.moduleId,
  }));
  const nearby = modules.filter(node => node.selected || overlaps(node.bounds, view));
  const focusModule = selection.moduleId ?? nearby.find(node => overlaps(node.bounds, { x: camera.x - 1, y: camera.y - 1, width: 2, height: 2 }))?.id;
  const moduleShards = nearby.flatMap(module => detail.modules.get(module.id) ?? []);
  const files: SceneNode[] = moduleShards.flatMap(shard => shard.files.map(file => ({
    id: file.id, kind: 'file', bounds: file.bounds, label: file.path.split('/').at(-1)!,
    subtitle: file.path, entry: file.entry, heat: file.heat, selected: file.id === selection.fileId,
  })));
  const nearbyFiles = files.filter(node => node.selected || overlaps(node.bounds, view));
  const focusFile = selection.fileId ?? nearbyFiles.find(node => overlaps(node.bounds, { x: camera.x - 1, y: camera.y - 1, width: 2, height: 2 }))?.id;
  const fileShards = nearbyFiles.flatMap(file => detail.files.get(file.id) ?? []);
  let level = requestedLevel;
  if (level !== 'modules' && (!moduleShards.length || focusModule && !detail.modules.has(focusModule))) level = 'modules';
  else if (level === 'symbols' && (!fileShards.length || focusFile && !detail.files.has(focusFile))) level = 'files';
  const symbols: SceneNode[] = fileShards.flatMap(shard => shard.symbols.map(symbol => ({
    id: symbol.id, kind: 'symbol', bounds: symbol.bounds, label: symbol.name,
    subtitle: symbol.kind, heat: symbol.heat, selected: symbol.id === selection.id,
  })));

  const candidates = level === 'modules' ? nearby : level === 'files' ? nearbyFiles : symbols;
  const rank = (node: SceneNode) => node.selected ? 0 : node.entry ? 1 : 2;
  const nodes = candidates.filter(node => node.selected || overlaps(node.bounds, view))
    .sort((a, b) => rank(a) - rank(b) || pathOrder(a.id, b.id)).slice(0, 180).reverse();
  const positioned = new Map(nodes.map(node => [node.id, node]));
  const fileOf = new Map(moduleShards.flatMap(shard => Object.entries(shard.symbolFiles ?? {})));
  const edgesById = new Map<string, Edge & { count?: number }>();
  const records = level === 'modules' ? overview.edges : [
    ...moduleShards.flatMap(shard => shard.edges), ...fileShards.flatMap(shard => shard.edges),
  ];
  records.forEach(edge => edgesById.set(edge.id, edge));
  const parents = new Map(files.map(file => [file.id, file]));
  const fileModules = new Map(moduleShards.flatMap(shard => shard.files.map(file => [file.id, file.moduleId] as const)));
  const edges: SceneEdge[] = [];
  const parallel = new Map<string, number>();
  let contextCount = 0, relatedCount = 0;
  for (const edge of edgesById.values()) {
    const explicit = edge.id === selection.edgeId;
    const related = !selection.edgeId && (edge.fromId === selection.id || edge.toId === selection.id);
    if (!explicit && (related ? relatedCount >= 8 : contextCount >= (level === 'symbols' ? 28 : 110))) continue;
    const sourceId = level === 'files' ? fileOf.get(edge.fromId) ?? edge.fromId : edge.fromId;
    const targetId = level === 'files' ? fileOf.get(edge.toId) ?? edge.toId : edge.toId;
    const from = positioned.get(sourceId) ?? (level === 'symbols' ? parents.get(fileOf.get(sourceId) ?? sourceId) : undefined);
    const to = positioned.get(targetId) ?? (level === 'symbols' ? parents.get(fileOf.get(targetId) ?? targetId) : undefined);
    if (!from || !to || from.id === to.id) continue;
    if (!explicit && level === 'files' && !related && fileModules.get(sourceId) !== fileModules.get(targetId)) continue;
    if (!explicit && level === 'symbols' && (!positioned.has(sourceId) || !positioned.has(targetId)) && !related) continue;
    if (related) relatedCount++;
    else if (!explicit) contextCount++;
    const selected = explicit || related;
    const pair = [from.id, to.id].sort(pathOrder).join(':');
    const index = parallel.get(pair) ?? 0;
    parallel.set(pair, index + 1);
    const shift = index ? Math.ceil(index / 2) * (index % 2 ? 1 : -1) * Math.min(13 / pixels, from.bounds.width / 6, from.bounds.height / 6, to.bounds.width / 6, to.bounds.height / 6) : 0;
    const dimmed = !selected && Boolean(selection.edgeId || level === 'symbols' && selection.id);
    edges.push({ edge, ...edgePoints(from.bounds, to.bounds, shift * (from.id < to.id ? 1 : -1)), selected, dimmed, count: edge.count });
  }
  edges.sort((a, b) => Number(a.selected) - Number(b.selected));

  const labels = new Set<string>();
  const occupied: Bounds[] = [];
  for (const node of [...nodes].reverse()) {
    if (labels.size >= 72) break;
    const screenWidth = node.bounds.width * pixels;
    if (!node.selected && screenWidth < (node.kind === 'module' ? 24 : .5)) continue;
    const at = toScreen(camera, center(node.bounds));
    const width = screenWidth >= 48
      ? Math.max(32, Math.min(210, screenWidth - 8, node.label.length * 8 + 12))
      : Math.max(64, Math.min(180, node.label.length * 8 + 14));
    const label = { x: at.x - width / 2, y: at.y - 10, width, height: 24 };
    if (!node.selected && occupied.some(rect => overlaps(rect, label))) continue;
    labels.add(node.id);
    occupied.push(label);
  }
  return { level, requestedLevel, nodes, regions: level === 'modules' ? [] : level === 'files' ? nearby : nearbyFiles, edges, labels };
}

export function hitTest(scene: VisibleScene, camera: Camera, screen: Point) {
  const point = toWorld(camera, screen);
  const contains = (bounds: Bounds, at: Point) => at.x >= bounds.x && at.x <= bounds.x + bounds.width && at.y >= bounds.y && at.y <= bounds.y + bounds.height;
  const node = [...scene.nodes].reverse().find(item => {
    const label = focusedSymbolLabel(item, camera);
    return contains(item.bounds, point) || label !== undefined && contains(label, screen);
  });
  const edge = [...scene.edges].reverse().find(item => {
    const a = toScreen(camera, item.from);
    const b = toScreen(camera, item.to);
    const dx = b.x - a.x, dy = b.y - a.y;
    const ratio = Math.max(0, Math.min(1, ((screen.x - a.x) * dx + (screen.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(screen.x - a.x - ratio * dx, screen.y - a.y - ratio * dy) <= 8;
  });
  return node ? { node } : edge ? { edge: edge.edge } : undefined;
}
