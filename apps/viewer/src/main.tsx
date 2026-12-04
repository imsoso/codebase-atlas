import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { center } from '../../../packages/graph-schema/src/index.ts';
import type {
  Edge, FileNode, RelationEndpoint, SearchItem as ServerSearchItem, SourceRange, Symbol,
} from '../../../packages/graph-schema/src/index.ts';
import {
  focusCamera, hitTest, initialCamera, project, semanticLevel, thresholds, toScreen, zoomAt,
} from '../../../packages/map-view/src/index.ts';
import type { Camera, Level, Selection, Viewport, VisibleScene } from '../../../packages/map-view/src/index.ts';
import { sampleTour } from '../../../packages/tour/src/index.ts';
import type { TourPlan, TourResult } from '../../../packages/tour/src/index.ts';
import { atlas, errorMessage, RequestError } from './api.ts';
import { ChangeRows, CompareStatus, edgeNames, Evidence, RelationPanel, SectionTitle, SourcePane } from './panels.tsx';
import { useAtlas } from './use-atlas.ts';
import './style.css';

const levelNames: Record<Level, string> = { modules: '模块', files: '文件', symbols: '符号' };
const stages: Record<string, string> = { input: '读取仓库', fetch: '获取 Git 提交', resolve: '解析 Git 版本', scan: '扫描源码文件', parse: '解析导入与重导出', layout: '计算地图布局', symbols: '索引符号与调用', 'overview-ready': '生成文件与符号分片', 'graph-cache-hit': '读取已缓存的图谱' };
const short = (path: string) => path.split('/').at(-1) ?? path;
type SearchItem = { id: string; name: string; description: string; run: () => void };
type Playback = { plan: TourPlan; elapsed: number; started?: number; raf?: number };
type TourMode = 'idle' | 'preparing' | 'playing' | 'paused' | 'complete' | 'steps';

function Viewer() {
  const data = useAtlas();
  const { overview, status, detail, revision, loadModule, loadFile, openSource, closeSource } = data;
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<Awaited<ReturnType<typeof import('./canvas.ts').createCanvas>>>(undefined);
  const camera = useRef<Camera>(undefined);
  const visible = useRef<VisibleScene>(undefined);
  const currentLevel = useRef<Level>('modules');
  const chosen = useRef<Selection>({});
  const navigation = useRef(0);
  const [selection, setSelection] = useState<Selection>({});
  const [edge, setEdge] = useState<Edge>();
  const [viewport, setViewport] = useState<Viewport>({ width: 1, height: 1 });
  const [surface, setSurface] = useState(0);
  const [canvasError, setCanvasError] = useState('');
  const [hud, setHud] = useState({ level: 'modules' as Level, requested: 'modules' as Level, zoom: '1.0' });
  const hudRef = useRef(hud);
  const pointer = useRef<{ x: number; y: number; startX: number; startY: number; pointerId: number; moved: boolean }>(undefined);
  const [query, setQuery] = useState('');
  const [activeResult, setActiveResult] = useState(0);
  const [commandOpen, setCommandOpen] = useState(false);
  const [serverSearch, setServerSearch] = useState<ServerSearchItem[]>([]);
  const [searchStatus, setSearchStatus] = useState<'idle' | 'loading' | 'ready' | 'pending' | 'error'>('idle');
  const [searchError, setSearchError] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [tour, setTour] = useState<TourResult>();
  const [tourMode, setTourMode] = useState<TourMode>('idle');
  const [caption, setCaption] = useState('');
  const [playedSeconds, setPlayedSeconds] = useState(0);
  const playback = useRef<Playback>(undefined);
  const elapsedRef = useRef(-1);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const element = stageRef.current!;
    const resize = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      setViewport({ width: Math.max(1, Math.floor(width)), height: Math.max(1, Math.floor(height)) });
    });
    resize.observe(element);
    let disposed = false;
    import('./canvas.ts').then(({ createCanvas }) => disposed ? undefined : createCanvas(element)).then(renderer => {
      if (!renderer) return;
      if (disposed) renderer.destroy();
      else { canvasRef.current = renderer; setSurface(1); }
    }).catch(error => { if (!disposed) setCanvasError(errorMessage(error)); });
    return () => {
      disposed = true;
      resize.disconnect();
      canvasRef.current?.destroy();
      canvasRef.current = undefined;
    };
  }, []);

  const draw = useCallback((next: Camera) => {
    if (!overview) return;
    camera.current = next;
    const scene = project(overview, detail, next, chosen.current, currentLevel.current);
    currentLevel.current = scene.level;
    visible.current = scene;
    canvasRef.current?.draw(scene, next);
    const zoom = next.zoom.toFixed(1);
    if (scene.level !== hudRef.current.level || scene.requestedLevel !== hudRef.current.requested || zoom !== hudRef.current.zoom) {
      hudRef.current = { level: scene.level, requested: scene.requestedLevel, zoom };
      setHud(hudRef.current);
    }
  }, [overview, detail]);

  const select = useCallback((target: Selection) => {
    const current = chosen.current;
    if (current.id === target.id && current.moduleId === target.moduleId && current.fileId === target.fileId && current.edgeId === target.edgeId) return;
    chosen.current = target;
    setSelection(target);
  }, []);

  useEffect(() => {
    if (!overview || viewport.width <= 1 || viewport.height <= 1) return;
    const fitted = initialCamera(overview.initialViewport, viewport);
    const previous = camera.current;
    const next = previous ? { ...previous, viewport, base: fitted.base } : fitted;
    draw(next);
  }, [overview, viewport, surface, draw]);

  useEffect(() => { if (camera.current) draw(camera.current); }, [draw, revision]);

  const requestAround = useCallback((next: Camera) => {
    if (!overview || data.currentStatus.current.state !== 'ready') return;
    const requested = semanticLevel(next.zoom, currentLevel.current);
    if (requested === 'modules') return;
    const scale = next.base * next.zoom;
    const intersects = (bounds: { x: number; y: number; width: number; height: number }) => {
      const point = toScreen(next, bounds);
      return point.x <= next.viewport.width && point.y <= next.viewport.height && point.x + bounds.width * scale >= 0 && point.y + bounds.height * scale >= 0;
    };
    const distance = (bounds: { x: number; y: number; width: number; height: number }) => {
      const mid = center(bounds);
      return Math.hypot(next.x - mid.x, next.y - mid.y);
    };
    const near = overview.modules.filter(module => intersects(module.bounds)).sort((a, b) => distance(a.bounds) - distance(b.bounds)).slice(0, 5);
    for (const module of near) {
      void loadModule(module.id).then(shard => {
        if (!shard || requested !== 'symbols') return;
        const ids = new Set(shard.symbolFileIds);
        shard.files.filter(file => ids.has(file.id) && intersects(file.bounds))
          .sort((a, b) => distance(a.bounds) - distance(b.bounds)).slice(0, 4).forEach(file => { void loadFile(file.id); });
      });
    }
  }, [overview, data.currentStatus, loadModule, loadFile]);

  useEffect(() => {
    if (!overview || status.state !== 'ready') return;
    let ignore = false;
    atlas.tour(overview.snapshotId).then(result => { if (!ignore) setTour(result); }, error => {
      if (!ignore) setTour({ available: false, reason: errorMessage(error) });
    });
    if (chosen.current.moduleId) void loadModule(chosen.current.moduleId);
    if (camera.current) requestAround(camera.current);
    return () => { ignore = true; };
  }, [overview, status.state, loadModule, requestAround]);

  useEffect(() => {
    if (!overview || status.state !== 'ready' || query.trim()) return;
    const first = overview.modules.find(module => module.id === selection.moduleId) ?? overview.modules[0];
    if (first) void loadModule(first.id);
  }, [overview, status.state, selection.moduleId, query, loadModule]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!overview || !trimmed) {
      setServerSearch([]);
      setSearchStatus('idle');
      setSearchError('');
      return;
    }
    const controller = new AbortController();
    setSearchStatus('loading');
    setSearchError('');
    const handle = window.setTimeout(() => {
      atlas.search(overview.snapshotId, trimmed, { limit: 15, signal: controller.signal })
        .then(response => {
          if (controller.signal.aborted) return;
          setServerSearch(response.items);
          setSearchStatus('ready');
        })
        .catch(error => {
          if (controller.signal.aborted) return;
          if (error instanceof RequestError && error.status === 503) {
            setServerSearch([]);
            setSearchStatus('pending');
            return;
          }
          setServerSearch([]);
          setSearchStatus('error');
          setSearchError(errorMessage(error));
        });
    }, 120);
    return () => {
      controller.abort();
      clearTimeout(handle);
    };
  }, [overview, status.state, query]);

  const cancelTour = useCallback(() => {
    const current = playback.current;
    if (current?.raf !== undefined) cancelAnimationFrame(current.raf);
    playback.current = undefined;
    setTourMode('idle');
    setCaption('');
  }, []);

  const manual = useCallback(() => {
    navigation.current++;
    cancelTour();
  }, [cancelTour]);

  function overviewView() {
    manual();
    select({});
    setEdge(undefined);
    closeSource();
    if (overview) draw(initialCamera(overview.initialViewport, viewport));
  }

  function focusModule(id: string) {
    manual();
    const module = overview?.modules.find(item => item.id === id);
    if (!module) return;
    setEdge(undefined);
    closeSource();
    select({ id, moduleId: id });
    if (camera.current) draw(focusCamera(camera.current, module.bounds, 'files'));
    void loadModule(id);
  }

  async function focusFile(file: FileNode) {
    manual();
    const token = navigation.current;
    setEdge(undefined);
    select({ id: file.id, moduleId: file.moduleId, fileId: file.id });
    if (camera.current) draw(focusCamera(camera.current, file.bounds, 'files'));
    await Promise.all([
      loadModule(file.moduleId), loadFile(file.id),
      openSource(file.id, 1),
    ]);
    if (token === navigation.current && camera.current) draw(camera.current);
  }

  async function focusFileById(fileId: string) {
    manual();
    const token = navigation.current;
    const shard = await loadFile(fileId);
    if (token !== navigation.current || !shard) return;
    setEdge(undefined);
    select({ id: shard.file.id, moduleId: shard.file.moduleId, fileId: shard.file.id });
    if (camera.current) draw(focusCamera(camera.current, shard.file.bounds, 'files'));
    await Promise.all([
      loadModule(shard.file.moduleId),
      openSource(shard.file.id, 1),
    ]);
    if (token === navigation.current && camera.current) draw(camera.current);
  }

  async function focusSymbol(symbol: Symbol) {
    manual();
    const token = navigation.current;
    const shard = await loadFile(symbol.fileId);
    if (token !== navigation.current || !shard) return;
    const bounds = shard.symbolBounds[symbol.id];
    if (!bounds) return;
    await loadModule(shard.file.moduleId);
    if (token !== navigation.current) return;
    setEdge(undefined);
    select({ id: symbol.id, moduleId: shard.file.moduleId, fileId: symbol.fileId });
    if (camera.current) draw(focusCamera(camera.current, bounds, 'symbols'));
    void openSource(symbol.fileId, symbol.declaration.startLine);
  }

  function focusEndpoint(endpoint: RelationEndpoint) {
    if (endpoint.kind === 'file') {
      void focusFileById(endpoint.fileId);
      return;
    }
    void focusSymbol({
      id: endpoint.entityId,
      fileId: endpoint.fileId,
      name: endpoint.name,
      qualifiedName: endpoint.name,
      kind: 'symbol',
      declaration: endpoint.declaration,
    });
  }

  function focusEdge(selected: Edge) {
    manual();
    setEdge(selected);
    closeSource();
    select({ ...chosen.current, edgeId: selected.id });
    if (camera.current) draw(camera.current);
  }

  const onWheel = useCallback((event: WheelEvent) => {
    if (!camera.current || !stageRef.current) return;
    event.preventDefault();
    manual();
    const rect = stageRef.current.getBoundingClientRect();
    const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? .037 : event.deltaMode === 2 ? .25 : .0017));
    const next = zoomAt(camera.current, { x: event.clientX - rect.left, y: event.clientY - rect.top }, factor);
    draw(next);
    requestAround(next);
  }, [draw, manual, requestAround]);

  useEffect(() => {
    const element = stageRef.current;
    element?.addEventListener('wheel', onWheel, { passive: false });
    return () => element?.removeEventListener('wheel', onWheel);
  }, [onWheel]);

  function zoom(factor: number) {
    if (!camera.current) return;
    manual();
    const next = zoomAt(camera.current, { x: viewport.width / 2, y: viewport.height / 2 }, factor);
    draw(next);
    requestAround(next);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!camera.current || event.button !== 0) return;
    pointer.current = { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, moved: false, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const record = pointer.current;
    if (!record || !camera.current || record.pointerId !== event.pointerId) return;
    const dx = event.clientX - record.x, dy = event.clientY - record.y;
    if (!record.moved && Math.hypot(event.clientX - record.startX, event.clientY - record.startY) <= 4) return;
    if (!record.moved) manual();
    record.moved = true;
    record.x = event.clientX;
    record.y = event.clientY;
    const scale = camera.current.base * camera.current.zoom;
    const next = { ...camera.current, x: camera.current.x - dx / scale, y: camera.current.y - dy / scale };
    draw(next);
    requestAround(next);
  }
  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const record = pointer.current;
    if (!record || record.pointerId !== event.pointerId || !camera.current || !visible.current) return;
    pointer.current = undefined;
    if (record.moved) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const match = hitTest(visible.current, camera.current, { x: event.clientX - rect.left, y: event.clientY - rect.top });
    if (match?.edge) focusEdge(match.edge);
    if (!match?.node) return;
    const node = match.node;
    if (node.kind === 'module') focusModule(node.id);
    if (node.kind === 'file') {
      const file = [...detail.modules.values()].flatMap(shard => shard.files).find(item => item.id === node.id);
      if (file) void focusFile(file);
    }
    if (node.kind === 'symbol') {
      const target = [...detail.files.values()].flatMap(shard => shard.symbols).find(item => item.id === node.id);
      if (target) void focusSymbol(target);
    }
  }

  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const applyFrame = useCallback((plan: TourPlan, elapsed: number) => {
    if (!camera.current) return false;
    const frame = sampleTour(plan, elapsed, camera.current.viewport);
    select(frame.selection);
    draw(frame.camera);
    const second = Math.floor(elapsed / 1000);
    if (second !== elapsedRef.current) {
      elapsedRef.current = second;
      setPlayedSeconds(second);
      setCaption(frame.caption);
    }
    if (frame.done && frame.selection.fileId) {
      const shard = detail.files.get(frame.selection.fileId);
      const symbol = shard?.symbols.find(item => item.id === frame.selection.id);
      if (symbol) void openSource(symbol.fileId, symbol.declaration.startLine);
    }
    return frame.done;
  }, [detail, draw, openSource, select]);

  const animate = useCallback((current: Playback) => {
    setTourMode('playing');
    const frame = (now: number) => {
      if (playback.current !== current) return;
      current.started ??= now - current.elapsed;
      current.elapsed = Math.min(current.plan.duration, now - current.started);
      if (applyFrame(current.plan, current.elapsed)) {
        current.raf = undefined;
        setTourMode('complete');
        return;
      }
      current.raf = requestAnimationFrame(frame);
    };
    current.raf = requestAnimationFrame(frame);
  }, [applyFrame]);

  async function startTour() {
    if (!tour?.available || !camera.current) return;
    manual();
    setEdge(undefined);
    closeSource();
    setNotice('');
    const current = { plan: tour.plan, elapsed: 0 };
    playback.current = current;
    setTourMode('preparing');
    const shards = await Promise.all([
      ...tour.plan.prefetch.modules.map(loadModule), ...tour.plan.prefetch.files.map(loadFile),
    ]);
    if (playback.current !== current) return;
    if (shards.some(shard => !shard)) {
      cancelTour();
      setNotice('导览分片加载失败。');
      return;
    }
    elapsedRef.current = -1;
    applyFrame(current.plan, 0);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) setTourMode('steps');
    else animate(current);
  }

  function toggleTour() {
    const current = playback.current;
    if (tourMode === 'paused' && current) { animate(current); return; }
    if (tourMode === 'playing' && current) {
      if (current.raf !== undefined) cancelAnimationFrame(current.raf);
      current.started = undefined;
      setTourMode('paused');
      return;
    }
    void startTour();
  }

  function nextStop() {
    const current = playback.current;
    if (!current) return;
    current.elapsed += 5000;
    if (applyFrame(current.plan, current.elapsed)) setTourMode('complete');
  }

  useEffect(() => () => {
    if (playback.current?.raf !== undefined) cancelAnimationFrame(playback.current.raf);
  }, []);

  const paths = new Map(overview?.evidenceFiles.map(file => [file.id, file.path]));
  const moduleById = new Map(overview?.modules.map(module => [module.id, module]));
  for (const shard of detail.modules.values()) for (const file of shard.files) paths.set(file.id, file.path);
  const activeFile = selection.fileId ? detail.files.get(selection.fileId) : undefined;
  const activeModule = selection.moduleId ? detail.modules.get(selection.moduleId) : undefined;
  const normal = query.trim().toLowerCase();
  const results: SearchItem[] = [];
  if (normal && overview) {
    for (const item of serverSearch) {
      if (item.kind === 'symbol') {
        results.push({
          id: item.entityId,
          name: item.qualifiedName,
          description: item.path + ' · L' + item.declaration.startLine,
          run: () => {
            void focusSymbol({
              id: item.entityId,
              fileId: item.fileId,
              name: item.name,
              qualifiedName: item.qualifiedName,
              kind: item.symbolKind,
              declaration: item.declaration,
            });
          },
        });
      } else {
        results.push({
          id: item.entityId,
          name: item.name,
          description: item.path,
          run: () => { void focusFileById(item.fileId); },
        });
      }
    }
    for (const module of overview.modules) {
      if (module.name.toLowerCase().includes(normal) || module.path.toLowerCase().includes(normal)) {
        results.push({ id: module.id, name: module.name, description: '模块 · ' + module.path, run: () => focusModule(module.id) });
      }
    }
    results.splice(15);
  }

  function chooseSearch(event?: FormEvent) {
    event?.preventDefault();
    const result = results[Math.min(activeResult, results.length - 1)];
    if (!result) return;
    result.run();
    setQuery('');
    setCommandOpen(false);
    searchRef.current?.blur();
  }

  function searchKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') { setCommandOpen(false); event.currentTarget.blur(); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveResult(index => Math.max(0, Math.min(results.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))));
    }
  }

  function showRange(range: SourceRange) {
    const last = range.endColumn === 1 && range.endLine > range.startLine ? range.endLine - 1 : range.endLine;
    void openSource(range.fileId, range.startLine, last);
  }

  const modules = overview?.modules ?? [];
  const edges = (overview?.edges ?? []).filter(item => !selection.moduleId || item.fromId === selection.moduleId || item.toId === selection.moduleId);
  const symbolList = activeFile ? [...new Map((activeFile.exports.length ? activeFile.exports : activeFile.symbols).map(symbol => [symbol.id, symbol])).values()]
    .sort((a, b) => Number(b.id === selection.id) - Number(a.id === selection.id) || a.qualifiedName.localeCompare(b.qualifiedName)) : [];
  const noCode = overview && modules.length === 0;
  const showSearch = commandOpen && normal;
  const playing = tourMode === 'playing' || tourMode === 'paused' || tourMode === 'complete' || tourMode === 'steps';
  const tourLabel = tourMode === 'preparing' ? '准备导览…' : tourMode === 'playing' ? '暂停导览' : tourMode === 'paused' ? '继续导览' : tourMode === 'complete' ? '重播导览' : '播放导览';
  const changes = overview?.changeSummary?.unplaced ?? [];

  return <div className="app">
    <header className="topbar">
      <div className="brand"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span><strong>Codebase Atlas</strong></div>
      <div className="repo" title={overview?.repository.name}><span className="repo-icon" aria-hidden="true">⌘</span>{overview?.repository.name ?? '正在打开仓库'}</div>
      <div className="top-actions">
        <span className={'status ' + status.state} role="status"><i />{status.state === 'ready' ? '索引完成' : status.state === 'error' ? '索引失败' : stages[status.stage] ?? '正在索引'}</span>
        <button className="primary" onClick={tourMode === 'steps' ? nextStop : toggleTour} disabled={!tour?.available || tourMode === 'preparing' || Boolean(canvasError)}
          title={tour && !tour.available ? tour.reason : undefined}><span aria-hidden="true">{tourMode === 'playing' ? 'Ⅱ' : '▸'}</span>{tourMode === 'steps' ? '导览下一站' : tourLabel}</button>
      </div>
    </header>

    <div className="workspace">
      <aside className="navigator" aria-label="仓库导航">
        <div className="navigator-head">
          <form className="search" role="search" onSubmit={chooseSearch}>
            <span aria-hidden="true" className="search-icon" />
            <input aria-label="搜索模块、文件或符号" placeholder="搜索模块、文件或符号" ref={searchRef} value={query}
              onFocus={() => setCommandOpen(true)} onBlur={() => setTimeout(() => setCommandOpen(false), 120)}
              onChange={event => { setQuery(event.target.value); setActiveResult(0); setCommandOpen(true); }} onKeyDown={searchKeys}
              role="combobox" aria-autocomplete="list" aria-expanded={Boolean(showSearch)} aria-controls="search-results"
              aria-activedescendant={showSearch && results[activeResult] ? 'result-' + results[activeResult].id : undefined} />
            <kbd>{navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} K</kbd>
          </form>
          {showSearch && <div className="search-results" id="search-results" role="listbox" aria-label="搜索结果">
            {searchStatus === 'pending' && <p className="muted" role="status">正在索引文件与符号…</p>}
            {searchStatus === 'error' && <p className="error" role="alert">{searchError}</p>}
            {searchStatus === 'loading' && results.length === 0 && <p className="muted" role="status">正在搜索…</p>}
            {searchStatus === 'ready' && results.length === 0 && <p className="muted">暂无匹配。</p>}
            {results.map((item, index) => <button id={'result-' + item.id} role="option" aria-selected={index === activeResult} key={item.id} onMouseDown={event => event.preventDefault()}
              onClick={() => { item.run(); setQuery(''); setCommandOpen(false); searchRef.current?.blur(); }}><strong>{item.name}</strong><small>{item.description}</small></button>)}
          </div>}
        </div>
        <div className="nav-scroll">
          <SectionTitle count={modules.length}>模块</SectionTitle>
          {modules.map(module => <button className={'nav-row' + (selection.moduleId === module.id ? ' selected' : '')} key={module.id} onClick={() => focusModule(module.id)} title={module.path}>
            <span className="folder-mark" aria-hidden="true" /><span>{module.name}</span><small>{module.fileCount}</small>
          </button>)}
          {activeModule && <div className="nav-group">
            <SectionTitle count={activeModule.files.length}>模块文件</SectionTitle>
            {activeModule.files.map(file => <button className={'nav-row' + (selection.fileId === file.id ? ' selected' : '')} key={file.id} onClick={() => void focusFile(file)} title={file.path}>
              <span className={'file-mark' + (file.entry ? ' entry' : '')} aria-hidden="true" /><span>{short(file.path)}</span>{Boolean(file.heat) && <small className="heat">{file.heat}</small>}{file.entry && <small>入口</small>}
            </button>)}
          </div>}
          {!!edges.length && <div className="nav-group">
            <SectionTitle count={edges.length}>模块依赖</SectionTitle>
            {edges.map(item => <button className={'nav-row dependency' + (edge?.id === item.id ? ' selected' : '')} key={item.id} onClick={() => focusEdge(item)}
              title={edgeNames[item.kind] + ' · ' + moduleById.get(item.fromId)?.name + ' → ' + moduleById.get(item.toId)?.name}>
              <span className={'edge-swatch ' + item.kind} /><span>{moduleById.get(item.fromId)?.name} → {moduleById.get(item.toId)?.name}</span><small>{item.count}</small>
            </button>)}
          </div>}
        </div>
        <div className="nav-footer">
          {overview && <CompareStatus comparison={overview.comparison} head={overview.repository.headSha} />}
          <span className="scope-text" title={overview?.repository.scope}>扫描范围 <code>{overview?.repository.scope ?? '…'}</code></span>
        </div>
      </aside>

      <main className="map" aria-label="架构地图">
        <div className="map-canvas" ref={stageRef} tabIndex={0} aria-label="地图画布。加减键缩放，0 键回到全景。"
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { pointer.current = undefined; }}
          onKeyDown={event => {
            if (event.key === '+' || event.key === '=') { event.preventDefault(); zoom(1.4); }
            if (event.key === '-') { event.preventDefault(); zoom(1 / 1.4); }
            if (event.key === '0') { event.preventDefault(); overviewView(); }
          }} />
        <div className="map-head">
          <div><div className="map-title">架构地图</div><div className="map-meta">{modules.length} 个模块 <span>·</span> {modules.reduce((count, module) => count + module.fileCount, 0)} 个文件</div></div>
          <div className="levels" aria-label="语义缩放层级">{(['modules', 'files', 'symbols'] as const).map(level => <span key={level} className={level === hud.level ? 'current' : ''} aria-current={level === hud.level ? 'step' : undefined}>{levelNames[level]}</span>)}</div>
        </div>
        {(!overview || noCode || canvasError) && <div className="center-message" role="status">
          <span className="center-mark" aria-hidden="true">⌗</span>
          <strong>{canvasError ? '地图画布无法启动' : status.error ? '索引失败' : noCode ? '当前扫描范围内没有支持的源码文件' : stages[status.stage] ?? '正在索引'}</strong>
          <p>{canvasError ? navigator.userAgent + ' · ' + canvasError : status.error?.message ?? (noCode ? '支持 TypeScript、JavaScript、Swift、Objective-C、Kotlin 和 Java。扫描范围：' + overview.repository.scope : '正在读取源码和依赖关系。')}</p>
          {!overview && !status.error && <progress value={status.progress} max={1} />}
        </div>}
        {overview && !noCode && <div className="zoom-controls" aria-label="缩放控制">
          <button aria-label="放大" onClick={() => zoom(1.4)}>+</button>
          <output aria-label="当前倍率">{hud.zoom}×</output>
          <button aria-label="缩小" onClick={() => zoom(1 / 1.4)}>−</button>
          <button className="reset" onClick={overviewView}>回到全景</button>
        </div>}
        <div className="map-footer">
          <div className="legend" aria-label="依赖图例">{Object.entries(edgeNames).map(([kind, label]) => <span key={kind}><i className={'edge-swatch ' + kind} />{label}</span>)}
            {overview?.comparison.status === 'ready' && overview.comparison.changedFileCount > 0 && <span><i className="heat-dot" />变更</span>}
          </div>
          {hud.requested !== hud.level && status.state !== 'error' && <span className="muted">正在载入{levelNames[hud.requested]}分片</span>}
        </div>
        {playing && <div className="tour-overlay" aria-live="off"><div><strong>{caption}</strong><span>{playedSeconds} / 15 秒</span></div><progress value={playedSeconds} max={15} /></div>}
        {(notice || tour?.available && tour.plan.notice || tour && !tour.available && tour.notice) && <div className="map-notice" role="status">{notice || (tour?.available ? tour.plan.notice : tour?.notice)}</div>}
      </main>

      <aside className="inspector" aria-label="源码与证据">
        <header className="inspector-head"><span className="code-mark" aria-hidden="true">‹/›</span><h2>源码与证据</h2>
          {data.source && <button className="icon-button" aria-label="关闭源码" onClick={closeSource}>×</button>}</header>
        <div className="inspector-scroll">
          {edge && <Evidence edge={edge} paths={paths} onSource={showRange} />}
          {activeFile && <div className="file-panel">
            <div className="inspection-heading"><span className="file-mark entry" />{short(activeFile.file.path)} <span className="subtle">{activeFile.file.language}</span></div>
            <div className="file-path" title={activeFile.file.path}>{activeFile.file.path}</div>
            {activeFile.change && <ChangeRows files={[activeFile.change]} />}
            {symbolList.length > 0 && <div className="symbols">
              <SectionTitle count={symbolList.length}>{activeFile.exports.length ? '导出符号' : '声明符号'}</SectionTitle>
              {symbolList.map(symbol => <button className={'symbol-row' + (selection.id === symbol.id ? ' selected' : '')} key={symbol.id} onClick={() => void focusSymbol(symbol)}>
                <span className="symbol-mark" aria-hidden="true">ƒ</span><span>{symbol.qualifiedName}</span><small>L{symbol.declaration.startLine}</small>
              </button>)}
            </div>}
            {!!activeFile.nativeImplementations?.length && <div className="symbols">
              <SectionTitle count={activeFile.nativeImplementations.length}>原生实现</SectionTitle>
              {activeFile.nativeImplementations.map(symbol => <button className="symbol-row" key={symbol.id} onClick={() => void focusSymbol(symbol)} title={symbol.path}>
                <span className="edge-swatch nativeBridge" aria-hidden="true" /><span>{short(symbol.path)} · {symbol.name}</span><small>L{symbol.declaration.startLine}</small>
              </button>)}
            </div>}
            {activeFile.edges.length > 0 && <details className="file-edges"><summary>{activeFile.edges.length} 条文件关系</summary>
              {activeFile.edges.map(item => <button className="evidence-row" key={item.id} onClick={() => focusEdge(item)}>
                <span>{edgeNames[item.kind]} · {short(paths.get(item.toId) ?? paths.get(item.locations[0].fileId) ?? '符号')}</span><b>{item.locations.length} 处</b>
              </button>)}
            </details>}
          </div>}
          {selection.id && selection.fileId && <RelationPanel
            snapshotId={overview?.snapshotId}
            ready={status.state === 'ready'}
            entityId={selection.id}
            entityKind={selection.id === selection.fileId ? 'file' : 'symbol'}
            entityName={selection.id === selection.fileId
              ? short(paths.get(selection.fileId) ?? activeFile?.file.path ?? selection.fileId)
              : (symbolList.find(symbol => symbol.id === selection.id)?.qualifiedName
                ?? activeFile?.symbols.find(symbol => symbol.id === selection.id)?.qualifiedName
                ?? selection.id)}
            onFocusEndpoint={focusEndpoint}
            onSource={showRange}
          />}
          {data.source?.state === 'ready' && <SourcePane data={data.source.data} end={data.source.end} />}
          {data.source?.state === 'loading' && <p className="inspection-empty" role="status">正在读取第 {data.source.line} 行…</p>}
          {data.source?.state === 'error' && <p className="inspection-empty error" role="alert">{data.source.message}</p>}
          {!edge && !activeFile && !data.source && <div className="inspection-empty"><span className="source-illustration" aria-hidden="true"><i /><i /><i /><i /></span><strong>选择要查看的源码</strong><p>打开文件、符号或依赖边，查看对应的源码位置。</p></div>}
          {!!changes.length && <details className="unplaced"><summary>其他变更文件 · {changes.length}</summary><ChangeRows files={changes} /></details>}
          {(data.detailError || status.state === 'error' && overview) && <p className="inspection-empty error" role="alert">{status.error ? '阶段 ' + (stages[status.stage] ?? status.stage) + '：' + status.error.message : data.detailError}</p>}
        </div>
        <footer className="inspector-footer"><span>{status.diagnosticCount} 条诊断</span>{tour && !tour.available && <span title={tour.reason}>导览不可用</span>}</footer>
      </aside>
    </div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<Viewer />);
