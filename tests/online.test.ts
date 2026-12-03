import assert from 'node:assert/strict';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { git } from '../apps/cli/src/input.ts';
import { hash } from '../apps/cli/src/storage.ts';
import { demoBase, demoRef, demoRepository } from '../demos/openai-agents.ts';
import type { FileDetail, ModuleDetail, Overview, SourceWindow } from '../packages/graph-schema/src/index.ts';
import type { TourResult } from '../packages/tour/src/index.ts';
import { canvasReady, launchChrome } from './chrome.ts';
import { outputDirectory, runJson, startCli, temp } from './helpers.ts';

test('public fixed GitHub commits fetch independently and link to Runner at line 627', { timeout: 240000 }, async t => {
  const cache = await temp(t, 'atlas remote e2e ');
  const env = { ...process.env, CODEBASE_ATLAS_CACHE: cache };
  const seed = process.env.ATLAS_ONLINE_SEED_CACHE;
  const objects = join(cache, 'objects', hash(demoRepository));
  if (seed) {
    await cp(join(seed, 'objects'), join(cache, 'objects'), { recursive: true });
    t.diagnostic('Using previously downloaded Git objects for the fixed-source browser check.');
  } else {
    const { graph: first } = await runJson(demoRepository, ['--ref', demoRef], env);
    assert.equal(first.repository.headSha, demoRef);
    assert.deepEqual(first.comparison, { status: 'not-requested' });
    assert.equal((await git(objects, ['rev-parse', '--is-shallow-repository'], true)).toString().trim(), 'true');
    await assert.rejects(git(objects, ['cat-file', '-e', demoBase + '^{commit}'], true));
    t.diagnostic('Target fetched from the empty object store. Base commit is absent.');
  }

  const args = ['--ref', demoRef, '--base', demoBase];
  const { graph, stderr } = await runJson(demoRepository, args, env);
  if (!seed) assert.match(stderr, /graph-cache-hit/);
  await git(objects, ['cat-file', '-e', demoBase + '^{tree}'], true);
  t.diagnostic('Both commits verified and the direct tree diff is available.');
  assert.equal(graph.changes?.baseSha, demoBase);
  assert.equal(graph.changes?.headSha, demoRef);
  const metadata = graph.changes?.files['packages/agents-core/src/metadata.ts'];
  assert.deepEqual([metadata?.added, metadata?.deleted], [2, 2]);

  const running = await startCli(demoRepository, args, env);
  t.after(running.stop);
  const prefix = await running.ready();
  const map = await running.get<Overview>(prefix + '/overview');
  assert.deepEqual(map.comparison, graph.comparison);
  const core = map.modules.find(module => module.path === 'packages/agents-core')!;
  const module = await running.get<ModuleDetail>(prefix + '/modules/' + core.id);
  const entry = module.files.find(file => file.path === 'packages/agents-core/src/index.ts')!;
  const detail = await running.get<FileDetail>(prefix + '/files/' + entry.id);
  const runner = detail.exports.find(symbol => symbol.name === 'Runner')!;
  const implementation = module.files.find(file => file.path === 'packages/agents-core/src/run.ts')!;
  assert.equal(runner.fileId, implementation.id);
  assert.equal(runner.declaration.startLine, 627);
  assert.ok(detail.edges.some(edge => edge.kind === 'reexport' && edge.fromId === entry.id && edge.toId === implementation.id));
  const source = await running.get<SourceWindow>(prefix + '/source/' + runner.fileId + '?line=627');
  assert.match(source.text.split('\n')[627 - source.startLine], /export class Runner/);
  assert.equal(source.githubUrl, demoRepository + '/blob/' + demoRef + '/packages/agents-core/src/run.ts#L627');
  const tour = await running.get<TourResult>(prefix + '/tour');
  assert.ok(tour.available && tour.plan.source === 'preset');
  assert.equal(tour.plan.keyframes.at(-1)?.selection.id, runner.id);

  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await page.goto(running.origin);
  await canvasReady(page, 'modules');
  await page.getByRole('button', { name: '播放导览' }).click();
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '导览下一站' }).click();
  await canvasReady(page, 'symbols');
  await page.locator('.code-line.active[data-line="627"]').getByText(/export class Runner/).waitFor();
  assert.equal(await page.locator('canvas').getAttribute('data-selected'), runner.id);
  assert.equal(await page.getByRole('link', { name: '在 GitHub 打开' }).getAttribute('href'), source.githubUrl);
  await page.screenshot({ path: join(await outputDirectory(), 'openai-agents-runner.png') });
});
