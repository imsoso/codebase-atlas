import { pathOrder } from '../../graph-schema/src/index.ts';
import type { Bounds, EdgeKind, FullGraph, MapLayout } from '../../graph-schema/src/index.ts';
import { focusCamera, initialCamera } from '../../map-view/src/index.ts';
import type { Camera, Selection, Viewport } from '../../map-view/src/index.ts';

const timeline = [0, 5000, 10000, 15000] as const;
export type Keyframe = {
  time: number;
  level: 'modules' | 'files' | 'symbols';
  bounds: Bounds;
  selection: Selection;
  caption: string;
};
export type TourPlan = {
  snapshotId: string;
  duration: 15000;
  source: 'preset' | 'automatic';
  keyframes: Keyframe[];
  prefetch: { modules: string[]; files: string[] };
  notice?: string;
};
export type TourResult = { available: true; plan: TourPlan } | { available: false; reason: string; notice?: string };
export type TourFrame = { camera: Camera; selection: Selection; caption: string; done: boolean };
export type TourPreset = {
  repository: string;
  sha: string;
  frames: [
    { time: 0; caption?: string },
    { time: 5000; module: string; caption?: string },
    { time: 10000; path: string; edge?: { kind: EdgeKind; from: string; to: string }; caption?: string },
    { time: 15000; path: string; symbol: string; caption?: string },
  ];
};

function union(a: Bounds, b: Bounds): Bounds {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

export function planTour(graph: FullGraph, layout: MapLayout, preset?: unknown): TourResult {
  const files = new Map(layout.files.map(file => [file.id, file]));
  const byPath = new Map(layout.files.map(file => [file.path, file]));
  const modules = new Map(layout.modules.map(module => [module.id, module]));
  const symbols = new Map(graph.symbols.map(symbol => [symbol.id, symbol]));
  const edgeOwner = (id: string) => files.get(symbols.get(id)?.fileId ?? id);
  let notice: string | undefined;
  let first, middle, target, edge, module;
  let captions: (string | undefined)[] = [];

  if (preset !== undefined) {
    const record = preset as TourPreset | null;
    try {
      if (!record || record.repository !== (graph.repository.github ?? graph.repository.name) || record.sha !== graph.repository.headSha) {
        throw new Error('仓库或提交不匹配');
      }
      if (!Array.isArray(record.frames) || record.frames.length !== timeline.length ||
        record.frames.some((frame, i) => frame?.time !== timeline[i] || frame.caption !== undefined && (typeof frame.caption !== 'string' || frame.caption.length > 140))) {
        throw new Error('关键帧时间或字幕无效');
      }
      module = layout.modules.find(item => item.path === record.frames[1].module);
      middle = byPath.get(record.frames[2].path);
      target = graph.symbols.find(symbol => symbol.qualifiedName === record.frames[3].symbol && files.get(symbol.fileId)?.path === record.frames[3].path);
      const spec = record.frames[2].edge;
      edge = spec && graph.edges.find(item => item.kind === spec.kind && edgeOwner(item.fromId)?.path === spec.from && edgeOwner(item.toId)?.path === spec.to);
      first = edge ? edgeOwner(edge.fromId) : middle;
      if (!module || !middle || !target || !layout.symbolBounds[target.id] || !first || first.moduleId !== module.id ||
        (spec && (!edge || edgeOwner(edge.toId)?.id !== middle.id))) {
        throw new Error('路径、边或源码符号无法定位');
      }
      captions = record.frames.map(frame => frame.caption);
    } catch (error) {
      notice = '导览预设已失效：' + (error instanceof Error ? error.message : '无法读取路线');
      module = middle = target = first = edge = undefined;
    }
  }

  if (!target) {
    const outgoing = new Map<string, FullGraph['edges']>();
    for (const item of graph.edges) {
      if (item.kind !== 'reexport' && item.kind !== 'staticCall') continue;
      const from = edgeOwner(item.fromId)?.id;
      if (!from) continue;
      const list = outgoing.get(from) ?? [];
      list.push(item);
      outgoing.set(from, list);
    }
    const ordered = [...layout.files].sort((a, b) => Number(b.entry) - Number(a.entry) || pathOrder(a.id, b.id));
    const byFile = new Map<string, FullGraph['symbols']>();
    for (const symbol of graph.symbols) {
      const group = byFile.get(symbol.fileId) ?? [];
      group.push(symbol);
      byFile.set(symbol.fileId, group);
    }
    const locate = (id: string) => {
      const view = symbols.get(id);
      return view && layout.symbolBounds[id] ? view : undefined;
    };
    for (const start of ordered) {
      const choices = (outgoing.get(start.id) ?? []).sort((a, b) =>
        Number(b.kind === 'reexport') - Number(a.kind === 'reexport') || pathOrder(a.id, b.id));
      for (const candidate of choices) {
        const destination = edgeOwner(candidate.toId);
        if (!destination || destination.id === start.id) continue;
        const candidates = start.exportedSymbolIds.map(locate).filter(symbol => symbol?.fileId === destination.id);
        const confirmed = locate(candidate.toId) ?? candidates[0] ?? destination.exportedSymbolIds.map(locate).find(symbol => symbol?.fileId === destination.id);
        if (!confirmed) continue;
        first = start;
        middle = destination;
        target = confirmed;
        edge = candidate;
        break;
      }
      if (target) break;
    }
    if (!target) {
      for (const start of ordered) {
        const symbol = start.exportedSymbolIds.map(locate).find(Boolean) ?? (byFile.get(start.id) ?? []).find(item => layout.symbolBounds[item.id]);
        if (!symbol) continue;
        first = start;
        middle = files.get(symbol.fileId)!;
        target = symbol;
        break;
      }
    }
    module = first && modules.get(first.moduleId);
  }

  if (!target || !module || !middle || !first) return { available: false, reason: '当前仓库没有可定位源码的导览终点。', notice };
  const declaration = files.get(target.fileId)!;
  const keyframes: Keyframe[] = [
    { time: 0, level: 'modules', bounds: layout.bounds, selection: {}, caption: captions[0] ?? '仓库全景' },
    { time: 5000, level: 'files', bounds: module.bounds, selection: { id: module.id, moduleId: module.id }, caption: captions[1] ?? '查看 ' + module.name },
    {
      time: 10000, level: 'files', bounds: union(first.bounds, middle.bounds),
      selection: { id: middle.id, moduleId: middle.moduleId, fileId: middle.id, edgeId: edge?.id },
      caption: captions[2] ?? (edge ? first.path.split('/').at(-1) + ' → ' + middle.path.split('/').at(-1) : '打开 ' + middle.path.split('/').at(-1)),
    },
    {
      time: 15000, level: 'symbols', bounds: layout.symbolBounds[target.id],
      selection: { id: target.id, moduleId: declaration.moduleId, fileId: declaration.id, edgeId: edge?.id },
      caption: captions[3] ?? target.qualifiedName + ' · 第 ' + target.declaration.startLine + ' 行',
    },
  ];
  return {
    available: true,
    plan: {
      snapshotId: graph.snapshotId, duration: 15000, source: preset !== undefined && !notice ? 'preset' : 'automatic', keyframes, notice,
      prefetch: {
        modules: [...new Set([module.id, first.moduleId, middle.moduleId, declaration.moduleId])],
        files: [...new Set([first.id, middle.id, declaration.id])],
      },
    },
  };
}

export function sampleTour(plan: TourPlan, elapsedMs: number, viewport: Viewport): TourFrame {
  const frames = plan.keyframes;
  const base = initialCamera(frames[0].bounds, viewport);
  const cameraFor = (frame: Keyframe) => frame.time === 0 ? base : focusCamera(base, frame.bounds, frame.level);
  const elapsed = Math.max(0, Math.min(plan.duration, elapsedMs));
  const start = frames.findLast(frame => frame.time <= elapsed) ?? frames[0];
  if (start === frames.at(-1)) return { camera: cameraFor(start), selection: start.selection, caption: start.caption, done: true };
  const next = frames[frames.indexOf(start) + 1];
  const fraction = (elapsed - start.time) / (next.time - start.time);
  const t = fraction * fraction * (3 - 2 * fraction);
  const a = cameraFor(start), b = cameraFor(next);
  return {
    camera: { ...base, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t,
      zoom: Math.exp(Math.log(a.zoom) + (Math.log(b.zoom) - Math.log(a.zoom)) * t) },
    selection: start.selection, caption: start.caption, done: false,
  };
}
