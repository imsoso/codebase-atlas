import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { Page } from 'playwright';
import { createAtlasServer } from '../apps/cli/src/server.ts';
import type { FileDetail, ModuleDetail, Overview } from '../packages/graph-schema/src/index.ts';
import { buildLayout } from '../packages/layout/src/index.ts';
import { fitZoom, initialCamera, thresholds } from '../packages/map-view/src/index.ts';
import { changeRepo } from './change-repo.ts';
import { canvasReady, launchChrome } from './chrome.ts';
import { fixture, graphs, outputDirectory, root, startCli, temp } from './helpers.ts';

async function captureLabel(page: Page, path: string) {
  const canvas = page.locator('canvas[data-level=symbols]');
  assert.match((await canvas.getAttribute('data-labels')) ?? '', /(?:^|\|)Runner(?:\||$)/);
  const rect = (await canvas.boundingBox())!;
  const image = await page.screenshot({
    path, clip: { x: Math.round(rect.x + rect.width / 2 - 58), y: Math.round(rect.y + rect.height / 2 - 25), width: 116, height: 46 },
  });
  const signature = await page.evaluate(async encoded => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + encoded;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let label = 0, fill = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      if (r > 95 && g > 160 && g > r + 40 && b > 120 && g > b + 8) label++;
      if (r >= 27 && r <= 48 && g >= 61 && g <= 95 && b >= 51 && b <= 82) fill++;
    }
    return { label, fill };
  }, image.toString('base64'));
  assert.ok(signature.label >= 35, 'Runner label mint pixels are visible');
  assert.ok(signature.fill >= 2000, 'highlighted node fill is visible');
  return signature;
}

test('real canvas shows all three layers and reaches the same Runner via keyboard and full tour', { timeout: 55000 }, async t => {
  const directory = await fixture(t, 'small-tour');
  const artifacts = await outputDirectory();
  const viewer = await startCli(directory, [], { ...process.env, CODEBASE_ATLAS_CACHE: await temp(t) });
  t.after(viewer.stop);
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(viewer.origin);
  await canvasReady(page, 'modules');
  await page.screenshot({ path: join(artifacts, '01-modules.png') });
  const prefix = await viewer.ready();
  const overview = await viewer.get<Overview>(prefix + '/overview');
  const moduleId = overview.modules[0].id;
  const shard = await viewer.get<ModuleDetail>(prefix + '/modules/' + moduleId);
  const entry = shard.files.find(file => file.path === 'src/index.ts')!;
  const implementation = shard.files.find(file => file.path === 'src/run.ts')!;
  const publicEntry = await viewer.get<FileDetail>(prefix + '/files/' + entry.id);
  const runner = publicEntry.exports.find(symbol => symbol.name === 'Runner')!;
  assert.equal(runner.fileId, implementation.id);
  const current = await viewer.get<FileDetail>(prefix + '/files/' + runner.fileId);
  const targetBounds = current.symbolBounds[runner.id];
  const box = (await page.locator('canvas').boundingBox())!;
  assert.ok(fitZoom(initialCamera(overview.initialViewport, { width: box.width, height: box.height }), targetBounds) < thresholds.symbolIn);

  await page.locator('.nav-row').filter({ hasText: /^src\s*2$/ }).click();
  await canvasReady(page, 'files');
  await page.locator('.nav-row').filter({ hasText: 'index.ts' }).click();
  await page.locator('.symbol-row').filter({ hasText: 'Runner' }).waitFor();
  await page.screenshot({ path: join(artifacts, '02-files.png') });
  const search = page.getByRole('combobox');
  await search.fill('Runner');
  await page.getByRole('option', { name: /Runner/ }).first().waitFor();
  await search.press('ArrowDown');
  await search.press('Enter');
  await canvasReady(page, 'symbols');
  await page.locator('.code-line.active[data-line="2"]').getByText('export class Runner {}').waitFor();
  const manualId = await page.locator('canvas').getAttribute('data-selected');
  assert.equal(manualId, runner.id);
  assert.deepEqual(current.symbols.find(symbol => symbol.id === manualId)?.bounds, targetBounds);
  const manual = await captureLabel(page, join(artifacts, 'runner-manual.png'));
  await page.screenshot({ path: join(artifacts, '03-symbols.png') });

  await page.getByRole('button', { name: '播放导览' }).click();
  await page.getByRole('button', { name: '暂停导览' }).click();
  await page.getByRole('button', { name: '继续导览' }).click();
  const canvas = page.locator('canvas');
  await canvas.hover({ position: { x: 75, y: 105 } });
  await page.mouse.wheel(0, -120);
  await page.getByRole('button', { name: '播放导览' }).waitFor();
  assert.equal(await page.locator('.tour-overlay').count(), 0);
  await page.getByRole('button', { name: '播放导览' }).click();
  await page.getByRole('button', { name: '重播导览' }).waitFor({ timeout: 21000 });
  await canvasReady(page, 'symbols');
  await page.locator('.code-line.active[data-line="2"]').getByText('export class Runner {}').waitFor();
  assert.equal(await canvas.getAttribute('data-selected'), manualId);
  const final = await captureLabel(page, join(artifacts, 'runner-tour.png'));
  assert.deepEqual(final, manual);
  assert.deepEqual(errors, []);
  await page.getByRole('button', { name: '重播导览' }).click();
  await page.locator('.tour-overlay').getByText('仓库全景').waitFor();
  await canvasReady(page, 'modules');
  await page.getByRole('button', { name: '回到全景' }).click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '播放导览' }).click();
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '导览下一站' }).click();
  await page.getByRole('button', { name: '重播导览' }).waitFor();
  await canvasReady(page, 'symbols');
  assert.equal(await canvas.getAttribute('data-selected'), runner.id);

  await writeFile(join(directory, 'src/run.ts'), 'export class Runner { changed = true; }\n');
  await assert.rejects(viewer.get(prefix + '/source/' + runner.fileId + '?line=2'), /SOURCE_CHANGED/);
});

test('browser opens dependency evidence while shard generation is on hold', async t => {
  const { input, overview, full } = await graphs(await fixture(t, 'workspace'));
  const layout = await buildLayout(overview);
  const server = await createAtlasServer(join(root, 'apps/cli/dist/viewer'));
  t.after(server.close);
  server.publishOverview(input, overview, layout);
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1360, height: 820 } });
  await page.goto(server.origin);
  await canvasReady(page, 'modules');
  const evidence = overview.aggregateEdges[0].locations[0];
  await page.locator('.dependency').first().click();
  await page.locator('.evidence .evidence-row').first().click();
  await page.locator('.code-line.active[data-line="' + evidence.startLine + '"]').first().waitFor();
  const route = server.origin + '/api/v1/snapshots/' + overview.snapshotId;
  assert.equal((await fetch(route + '/files/' + evidence.fileId)).status, 503);
  const search = page.getByRole('combobox');
  await search.fill('core');
  await page.locator('.search-results').getByText('正在索引文件与符号…').waitFor();
  await page.getByRole('option', { name: /core/ }).first().waitFor();
  await search.fill('');
  server.publishFull(full, await buildLayout(full, { overviewLayout: layout }));
  await page.getByText('索引完成').waitFor();
  assert.equal((await fetch(route + '/files/' + evidence.fileId)).status, 200);
  assert.equal(await page.locator('.source-path').innerText(), overview.evidenceFiles.find(file => file.id === evidence.fileId)?.path);
});

test('browser distinguishes scope-only zero changes using the overview response', async t => {
  const { directory, base, head } = await changeRepo(t);
  const viewer = await startCli(join(directory, 'unchanged'), ['--ref', head, '--base', base], { ...process.env, CODEBASE_ATLAS_CACHE: await temp(t) });
  t.after(viewer.stop);
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/api/v1/snapshots/*/{files,modules,tour}/**', route => route.abort());
  await page.goto(viewer.origin);
  await page.getByText('无变更', { exact: true }).waitFor();
  assert.equal(await page.locator('dd[title="' + base + '"]').innerText(), base.slice(0, 12));
  assert.equal(await page.locator('dd[title="' + head + '"]').innerText(), head.slice(0, 12));
});

test('React Native bridge navigation opens the Swift and Kotlin implementations', { timeout: 35000 }, async t => {
  const directory = await fixture(t, 'mobile');
  const viewer = await startCli(directory, [], { ...process.env, CODEBASE_ATLAS_CACHE: await temp(t) });
  t.after(viewer.stop);
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(viewer.origin);
  await canvasReady(page, 'modules');
  await page.locator('.dependency[title="原生桥接 · src → ios"]').waitFor();
  const openEntry = async () => {
    await page.locator('.nav-row[title="src"]').click();
    await page.locator('.nav-row[title="src/index.ts"]').click();
    await page.getByRole('heading', { name: /原生实现/ }).waitFor();
  };
  await openEntry();
  await page.getByRole('button', { name: /Device\.swift · ping/ }).click();
  await canvasReady(page, 'symbols');
  await page.locator('.code-line.active[data-line="7"] code').filter({ hasText: '@objc' }).waitFor();
  assert.match(await page.locator('.code-line[data-line="8"] code').innerText(), /func ping/);
  assert.equal(await page.locator('.source-path').innerText(), 'ios/Device.swift');
  await page.screenshot({ path: join(await outputDirectory(), 'react-native-to-swift.png') });

  await openEntry();
  await page.getByRole('button', { name: /DeviceModule\.kt · ping/ }).click();
  await canvasReady(page, 'symbols');
  await page.locator('.source-path').filter({ hasText: /^android\/DeviceModule\.kt$/ }).waitFor();
  await page.locator('.code-line.active code').filter({ hasText: '@ReactMethod' }).waitFor();
  await page.screenshot({ path: join(await outputDirectory(), 'react-native-to-kotlin.png') });
});

test('full-repo search and relation panel navigate workspace symbols, re-export files and direct file calls', { timeout: 35000 }, async t => {
  const directory = await fixture(t, 'workspace');
  const viewer = await startCli(directory, [], { ...process.env, CODEBASE_ATLAS_CACHE: await temp(t) });
  t.after(viewer.stop);
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(viewer.origin);
  await canvasReady(page, 'modules');
  await page.getByText('索引完成').waitFor();

  // Search normalize from overview without opening declaration file first
  const search = page.getByRole('combobox');
  await search.fill('normalize');
  await page.getByRole('option', { name: /normalize/ }).first().waitFor();
  await search.press('Enter');
  await canvasReady(page, 'symbols');
  await page.locator('.source-path').filter({ hasText: /^packages\/core\/src\/run\.ts$/ }).waitFor();
  await page.locator('.code-line.active').first().waitFor();

  // Relation panel shows upstream (boot, Runner.run, packages/app/src/index.ts L16) and downstream (format)
  const panel = page.locator('.relation-panel');
  await panel.waitFor();
  await panel.locator('.relation-item', { hasText: 'boot' }).waitFor();
  await panel.locator('.relation-item', { hasText: 'Runner.run' }).waitFor();
  const appFileRelation = panel.locator('.relation-item', { hasText: 'L16' });
  await appFileRelation.waitFor();
  assert.match(await appFileRelation.innerText(), /packages\/app\/src\/index\.ts/);
  await panel.locator('.relation-item', { hasText: 'format' }).waitFor();

  // Expand packages/app/src/index.ts file node: only L16 top-level call, no boot calls
  await appFileRelation.getByRole('button', { name: '展开' }).click();
  const nestedItems = appFileRelation.locator('.relation-list .relation-item');
  await nestedItems.first().waitFor();
  assert.equal(await nestedItems.count(), 1);
  assert.match(await nestedItems.first().innerText(), /normalize/);
  await nestedItems.first().getByRole('button', { name: 'L16' }).click();
  await page.locator('.source-path').filter({ hasText: /^packages\/app\/src\/index\.ts$/ }).waitFor();
  await page.locator('.code-line.active[data-line="16"]').waitFor();

  // Search pure re-export file core/src/index.ts
  await search.fill('core/src/index.ts');
  await page.getByRole('option', { name: /packages\/core\/src\/index\.ts/ }).first().waitFor();
  await search.press('Enter');
  await page.locator('.source-path').filter({ hasText: /^packages\/core\/src\/index\.ts$/ }).waitFor();
});

test('mobile relation panel connects JS calls to Swift/Kotlin/Java and reverses from native symbols', { timeout: 35000 }, async t => {
  const directory = await fixture(t, 'mobile');
  const viewer = await startCli(directory, [], { ...process.env, CODEBASE_ATLAS_CACHE: await temp(t) });
  t.after(viewer.stop);
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(viewer.origin);
  await canvasReady(page, 'modules');
  await page.getByText('索引完成').waitFor();

  const search = page.getByRole('combobox');
  await search.fill('boot');
  await page.getByRole('option', { name: /boot/ }).first().waitFor();
  await search.press('Enter');
  await canvasReady(page, 'symbols');

  const panel = page.locator('.relation-panel');
  await panel.waitFor();
  const swiftPing = panel.locator('.relation-item', { hasText: 'ios/Device.swift' });
  const kotlinPing = panel.locator('.relation-item', { hasText: 'android/DeviceModule.kt' });
  const javaPing = panel.locator('.relation-item', { hasText: 'android/JavaDevice.java' });
  await swiftPing.waitFor();
  await kotlinPing.waitFor();
  await javaPing.waitFor();
  await swiftPing.getByRole('button', { name: 'L9' }).waitFor();
  await kotlinPing.getByRole('button', { name: 'L9' }).waitFor();
  await javaPing.getByRole('button', { name: 'L10' }).waitFor();
  assert.equal(await panel.locator('.relation-item', { hasText: 'unregistered' }).count(), 0);
  assert.equal(await panel.locator('.relation-loc', { hasText: 'L16' }).count(), 0);

  // Reverse lookup from Swift Device.ping to JS caller boot (L9), excluding shadowed L16
  await swiftPing.locator('.relation-node').click();
  await canvasReady(page, 'symbols');
  await page.locator('.source-path').filter({ hasText: /^ios\/Device\.swift$/ }).waitFor();
  await panel.locator('.relation-target', { hasText: 'DeviceModule.ping' }).waitFor();
  const caller = panel.locator('.relation-item', { hasText: 'boot' });
  await caller.waitFor();
  await caller.getByRole('button', { name: 'L9' }).waitFor();
  assert.equal(await panel.locator('.relation-item', { hasText: 'shadow' }).count(), 0);
});
