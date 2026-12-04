import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLayout } from '../packages/layout/src/index.ts';
import { focusCamera, fitZoom, hitTest, initialCamera, project, semanticLevel, thresholds, toScreen, toWorld, zoomAt } from '../packages/map-view/src/index.ts';
import { center } from '../packages/graph-schema/src/index.ts';
import type { FileDetail, ModuleDetail, Overview } from '../packages/graph-schema/src/index.ts';
import { planTour, sampleTour } from '../packages/tour/src/index.ts';
import { fixture, graphs } from './helpers.ts';

function view(graph: Awaited<ReturnType<typeof graphs>>['overview'], layout: Awaited<ReturnType<typeof buildLayout>>): Overview {
  return { snapshotId: graph.snapshotId, repository: graph.repository, comparison: graph.comparison,
    modules: layout.modules, edges: graph.aggregateEdges, evidenceFiles: graph.evidenceFiles,
    initialViewport: layout.bounds, layoutVersion: layout.layoutVersion };
}

test('ELK folds dependency cycles and appends stable file and symbol bounds', async t => {
  const dir = await fixture(t, 'workspace');
  const { overview, full } = await graphs(dir);
  assert.ok(overview.aggregateEdges.some(edge => overview.aggregateEdges.some(reverse => edge.fromId === reverse.toId && edge.toId === reverse.fromId)));
  const first = await buildLayout(overview);
  const second = await buildLayout(overview);
  assert.deepEqual(first, second);
  const detailed = await buildLayout(full, { overviewLayout: first });
  assert.deepEqual(detailed.modules, first.modules);
  assert.deepEqual(await buildLayout(full), detailed);
  for (const symbol of full.symbols) {
    const file = detailed.files.find(file => file.id === symbol.fileId)!;
    const box = detailed.symbolBounds[symbol.id];
    assert.ok(box.width > 0 && box.height > 0);
    assert.ok(box.x >= file.bounds.x && box.y >= file.bounds.y);
    assert.ok(box.x + box.width <= file.bounds.x + file.bounds.width);
    assert.ok(box.y + box.height <= file.bounds.y + file.bounds.height);
  }
});

test('semantic zoom uses hysteresis, stable cursor and a selected symbol even with a delayed shard', async t => {
  assert.equal(semanticLevel(1.979, 'modules'), 'modules');
  assert.equal(semanticLevel(1.98, 'modules'), 'files');
  assert.equal(semanticLevel(1.62, 'files'), 'files');
  assert.equal(semanticLevel(1.619, 'files'), 'modules');
  assert.equal(semanticLevel(4.4, 'files'), 'symbols');
  assert.equal(semanticLevel(3.6, 'symbols'), 'symbols');
  assert.equal(semanticLevel(3.599, 'symbols'), 'files');
  const { overview, full } = await graphs(await fixture(t, 'small-tour'));
  const layout = await buildLayout(full);
  const map = view(overview, layout);
  const viewport = { width: 720, height: 640 };
  const camera = initialCamera(map.initialViewport, viewport);
  const fixed = { x: 179, y: 306 };
  const before = toWorld(camera, fixed);
  const after = toWorld(zoomAt(camera, fixed, 1.25), fixed);
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 1e-9);
  const runner = full.symbols.find(symbol => symbol.name === 'Runner')!;
  const file = layout.files.find(file => file.id === runner.fileId)!;
  const selection = { id: runner.id, fileId: file.id, moduleId: file.moduleId };
  const detail = { modules: new Map<string, ModuleDetail>(), files: new Map<string, FileDetail>() };
  const bounds = layout.symbolBounds[runner.id];
  assert.ok(fitZoom(camera, bounds) < thresholds.symbolIn);
  const focused = focusCamera(camera, bounds, 'symbols');
  assert.equal(focused.zoom, thresholds.symbolIn);
  assert.equal(project(map, detail, focused, selection, 'modules').level, 'modules');
  detail.modules.set(file.moduleId, { moduleId: file.moduleId, files: layout.files, edges: full.edges, entryFileIds: [], symbolFileIds: [file.id] });
  assert.equal(project(map, detail, focused, selection, 'modules').level, 'files');
  detail.files.set(file.id, { file, exports: [runner], symbols: [{ ...runner, bounds }], symbolBounds: { [runner.id]: bounds }, edges: [] });
  const scene = project(map, detail, focused, selection, 'files');
  assert.equal(scene.level, 'symbols');
  assert.ok(scene.labels.has(runner.id));
  assert.equal(hitTest(scene, focused, toScreen(focused, center(bounds)))?.node?.id, runner.id);
  const generated = planTour(full, layout);
  assert.ok(generated.available);
  assert.equal(generated.plan.source, 'automatic');
  const final = sampleTour(generated.plan, 15000, viewport);
  assert.deepEqual(final.camera, focused);
  assert.equal(final.selection.id, runner.id);
  assert.ok(final.done);
  const invalid = planTour(full, layout, { repository: 'elsewhere' });
  assert.ok(invalid.available && invalid.plan.notice);
  const preset = planTour({ ...full, repository: { ...full.repository, headSha: 'a'.repeat(40) } }, layout, {
    repository: full.repository.name, sha: 'a'.repeat(40), frames: [
      { time: 0 }, { time: 5000, module: 'src' },
      { time: 10000, path: 'src/run.ts', edge: { kind: 'reexport', from: 'src/index.ts', to: 'src/run.ts' } },
      { time: 15000, path: 'src/run.ts', symbol: 'Runner' },
    ],
  });
  assert.ok(preset.available && preset.plan.source === 'preset');
});
