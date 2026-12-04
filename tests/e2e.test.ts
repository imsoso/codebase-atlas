import assert from 'node:assert/strict';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { createAtlasServer } from '../apps/cli/src/server.ts';
import type { Overview, RelationsResponse, SearchResponse, SourceWindow } from '../packages/graph-schema/src/index.ts';
import { buildLayout } from '../packages/layout/src/index.ts';
import { changeRepo } from './change-repo.ts';
import { cli, exec, fixture, graphs, root, runJson, startCli, temp } from './helpers.ts';

const staticRoot = join(root, 'apps/cli/dist/viewer');

async function envFor(t: Parameters<typeof temp>[0]) {
  return { ...process.env, CODEBASE_ATLAS_CACHE: await temp(t, 'atlas e2e cache ') };
}

test('CLI exits with documented codes and outputs pure JSON', async t => {
  const input = await fixture(t, 'workspace');
  const env = await envFor(t);
  const help = await exec(process.execPath, [cli, '--help'], { env });
  assert.match(help.stdout, /--base compares/);
  await assert.rejects(exec(process.execPath, [cli, input, '--base', 'main', '--json'], { env }), { code: 2 });
  await assert.rejects(exec(process.execPath, [cli, input + '/missing', '--json'], { env }), { code: 1 });
  await assert.rejects(exec(process.execPath, [cli, 'https://example.com/owner/repo', '--json'], { env }), { code: 2 });
  const first = await runJson(input, [], env);
  assert.equal(first.graph.schemaVersion, 1);
  assert.equal(first.graph.phase, 'full');
  assert.ok(first.graph.files.length > 0);
  const second = await runJson(input, [], env);
  assert.equal(second.graph.snapshotId, first.graph.snapshotId);
  assert.match(second.stderr, /graph-cache-hit/);
});

test('opens evidence during overview and enforces the loopback boundary before reading data', async t => {
  const directory = await fixture(t, 'workspace');
  const { input, overview, full } = await graphs(directory);
  const server = await createAtlasServer(staticRoot);
  t.after(() => server.close());
  const layout = await buildLayout(overview);
  server.publishOverview(input, overview, layout);
  const base = server.origin + '/api/v1/snapshots/' + overview.snapshotId;
  const loc = overview.aggregateEdges[0].locations[0];
  const detailUrl = base + '/files/' + loc.fileId;
  const sourceUrl = base + '/source/' + loc.fileId + '?line=' + loc.startLine;
  assert.equal((await fetch(server.origin)).status, 200);
  assert.equal((await fetch(server.origin + '/api/v1/status').then(response => response.json())).state, 'overview-ready');
  assert.equal((await fetch(detailUrl)).status, 503);
  assert.equal((await fetch(base + '/files/file-unknown')).status, 404);
  const permitted = await fetch(sourceUrl, { headers: { Origin: server.origin, 'X-Forwarded-Host': 'ignored.invalid' } });
  assert.equal(permitted.status, 200);
  assert.equal(permitted.headers.get('Cache-Control'), 'no-store');
  const source = await permitted.json() as SourceWindow;
  assert.equal(source.line, loc.startLine);
  assert.match(source.text, /import|export|require/);
  const port = new URL(server.origin).port;
  for (const headers of [
    { Origin: 'https://invalid.example' },
    { Host: 'elsewhere.invalid' },
    ['Host', '127.0.0.1:' + port, 'Host', 'elsewhere.invalid'],
  ]) {
    for (const url of [server.origin, server.origin + '/api/v1/status', sourceUrl]) {
      const denied = await new Promise<{ status?: number; body: string; cors?: string }>((resolve, reject) => {
        const req = request(url, { headers }, res => {
          let body = '';
          res.on('data', chunk => body += chunk);
          res.on('end', () => resolve({ status: res.statusCode, body, cors: res.headers['access-control-allow-origin'] }));
        });
        req.on('error', reject);
        req.end();
      });
      assert.equal(denied.status, 403);
      assert.equal(denied.cors, undefined);
      assert.match(denied.body, /FORBIDDEN_ORIGIN/);
      assert.ok(!denied.body.includes(source.path));
    }
  }
  assert.equal((await fetch(base + '/source/' + loc.fileId + '?line=0')).status, 400);
  assert.equal((await fetch(base + '/source/' + loc.fileId + '?line=9888')).status, 400);
  assert.equal((await fetch(base.replace(overview.snapshotId, 'snapshot-previous') + '/overview')).status, 409);
  server.publishFull(full, await buildLayout(full, { overviewLayout: layout }));
  assert.equal((await fetch(detailUrl)).status, 200);
  assert.deepEqual(await fetch(sourceUrl).then(response => response.json()), source);
  await writeFile(join(directory, source.path), 'export const updated = true;\n');
  assert.equal((await fetch(sourceUrl)).status, 409);
});

test('retains overview and diagnostics if generating shards fails', async t => {
  const { input, overview } = await graphs(await fixture(t, 'workspace'));
  const server = await createAtlasServer(staticRoot);
  t.after(() => server.close());
  server.publishOverview(input, overview, await buildLayout(overview));
  server.progress('symbols', .65);
  server.fail(new Error('test detail failure'));
  const endpoint = server.origin + '/api/v1/snapshots/' + overview.snapshotId;
  const failure = await fetch(server.origin + '/api/v1/status').then(response => response.json());
  assert.equal(failure.stage, 'symbols');
  assert.equal(failure.state, 'error');
  assert.ok(failure.diagnostics.some((item: { message: string }) => item.message === 'test detail failure'));
  assert.equal((await fetch(endpoint + '/overview')).status, 200);
  assert.equal((await fetch(endpoint + '/files/' + overview.evidenceFiles[0].id)).status, 500);
  assert.equal((await fetch(endpoint + '/source/' + overview.evidenceFiles[0].id)).status, 200);
});

test('scope-only comparison reports ready and zero changes in JSON and overview', async t => {
  const { directory, base, head } = await changeRepo(t);
  const env = await envFor(t);
  const scope = join(directory, 'unchanged');
  const args = ['--ref', head, '--base', base];
  const json = await runJson(scope, args, env);
  const viewer = await startCli(scope, args, env);
  t.after(viewer.stop);
  const prefix = await viewer.ready();
  const map = await viewer.get<Overview>(prefix + '/overview');
  assert.deepEqual(json.graph.comparison, { status: 'ready', requestedBase: base, baseSha: base, changedFileCount: 0 });
  assert.deepEqual(map.comparison, json.graph.comparison);
  assert.deepEqual(json.graph.changes?.files, {});
});

test('a failed remote base fetch is retried against the same cached target graph', async t => {
  const { directory, base, head } = await changeRepo(t);
  const commands = await temp(t, 'atlas git shim ');
  await mkdir(join(commands, 'bin'));
  const gitPath = process.platform === 'win32' ? 'git.exe' : (await exec('which', ['git'])).stdout.trim();
  const shim = join(commands, 'bin/git');
  await writeFile(shim, `#!/usr/bin/env node
const child = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
const fetchIndex = args.indexOf('fetch');
if (fetchIndex >= 0) {
  const remote = args.findIndex(arg => arg === 'https://github.com/example/test');
  if (remote < 0) process.exit(71);
  const ref = args[remote + 1].split(':')[0];
  fs.appendFileSync(process.env.ATLAS_TEST_GIT_LOG, ref + '\\n');
  if (ref === process.env.ATLAS_TEST_FAIL_REF) {
    process.stderr.write('simulated base fetch failure\\n');
    process.exit(1);
  }
  args[remote] = require('node:url').pathToFileURL(process.env.ATLAS_TEST_GIT_FIXTURE).href;
  args.splice(fetchIndex, 0, '-c', 'protocol.file.allow=always');
}
const result = child.spawnSync(${JSON.stringify(gitPath)}, args, { stdio: 'inherit' });
process.exit(result.status ?? 1);
`);
  await chmod(shim, 0o755);
  const remote = 'https://github.com/example/test';
  const baseRef = 'refs/tags/baseline-tag';
  const env = { ...await envFor(t), PATH: join(commands, 'bin') + ':' + process.env.PATH, ATLAS_TEST_GIT_FIXTURE: directory, ATLAS_TEST_GIT_LOG: join(commands, 'fetch.log') };
  for (const scenario of ['not-requested', 'unavailable', 'ready'] as const) {
    const args = ['--ref', head, ...(scenario === 'not-requested' ? [] : ['--base', baseRef])];
    const options = scenario === 'unavailable' ? { ...env, ATLAS_TEST_FAIL_REF: baseRef } : env;
    const { graph, stderr } = await runJson(remote, args, options);
    if (scenario !== 'not-requested') assert.match(stderr, /graph-cache-hit/);
    const viewer = await startCli(remote, args, options);
    try {
      const map = await viewer.get<Overview>((await viewer.ready()) + '/overview');
      const comparison = graph.comparison;
      assert.deepEqual(map.comparison, comparison);
      assert.equal(comparison.status, scenario);
      if (comparison.status === 'ready') {
        assert.equal(comparison.baseSha, base);
        assert.equal(comparison.changedFileCount, Object.keys(graph.changes!.files).length);
        assert.equal(comparison.changedFileCount, 6);
      } else {
        assert.ok(!('changedFileCount' in comparison));
        assert.ok(!('changes' in graph));
        if (comparison.status === 'unavailable') {
          assert.equal(comparison.failureStage, 'fetch');
          assert.equal(comparison.requestedBase, baseRef);
        }
      }
      } finally {
      await viewer.stop();
    }
  }
});

test('search and relations endpoints enforce validation, status transitions, pagination, cycles and direct file matching', async t => {
  const directory = await fixture(t, 'workspace');
  const { input, overview, full } = await graphs(directory);
  const server = await createAtlasServer(staticRoot);
  t.after(() => server.close());
  const layout = await buildLayout(overview);
  server.publishOverview(input, overview, layout);
  const base = server.origin + '/api/v1/snapshots/' + overview.snapshotId;

  // overview-ready: invalid params -> 400; valid requests -> 503 DETAIL_PENDING
  assert.equal((await fetch(base + '/search?q=%20%20')).status, 400);
  assert.equal((await fetch(base + '/search?q=' + 'a'.repeat(129))).status, 400);
  assert.equal((await fetch(base + '/search?q=normalize&limit=0')).status, 400);
  assert.equal((await fetch(base + '/search?q=normalize&limit=101')).status, 400);
  assert.equal((await fetch(base + '/search?q=normalize&offset=-1')).status, 400);
  const appIndex = full.files.find(file => file.path === 'packages/app/src/index.ts')!;
  assert.equal((await fetch(base + '/relations/' + appIndex.id + '?direction=sideways')).status, 400);
  assert.equal((await fetch(base + '/relations/' + appIndex.id + '?kind=import')).status, 400);

  const pendingSearch = await fetch(base + '/search?q=normalize');
  assert.equal(pendingSearch.status, 503);
  assert.equal((await pendingSearch.json()).error.code, 'DETAIL_PENDING');
  const pendingRel = await fetch(base + '/relations/' + appIndex.id);
  assert.equal(pendingRel.status, 503);
  assert.equal((await pendingRel.json()).error.code, 'DETAIL_PENDING');
  assert.equal((await fetch(base.replace(overview.snapshotId, 'snapshot-old') + '/search?q=normalize')).status, 409);

  // Add a synthetic cycle on two existing symbols to verify cycle handling in relations
  const boot = full.symbols.find(symbol => symbol.qualifiedName === 'boot')!;
  const normalize = full.symbols.find(symbol => symbol.qualifiedName === 'normalize')!;
  const format = full.symbols.find(symbol => symbol.qualifiedName === 'format')!;
  const cycleEdge = {
    id: 'edge-synthetic-cycle',
    kind: 'staticCall' as const,
    fromId: format.id,
    toId: normalize.id,
    locations: [format.declaration],
  };
  const augmented = { ...full, edges: [...full.edges, cycleEdge] };
  server.publishFull(augmented, await buildLayout(augmented, { overviewLayout: layout }));

  // ready: unknown entity -> 404; empty match -> 200 []
  assert.equal((await fetch(base + '/relations/file-missing')).status, 404);
  const emptySearch = await fetch(base + '/search?q=noSuchSymbolXYZ').then(r => r.json()) as SearchResponse;
  assert.deepEqual(emptySearch, { snapshotId: full.snapshotId, items: [], nextOffset: null });

  // Pure re-export file hit + normalize hit
  const coreIndexSearch = await fetch(base + '/search?q=core/src/index.ts').then(r => r.json()) as SearchResponse;
  assert.equal(coreIndexSearch.items[0].kind, 'file');
  assert.equal(coreIndexSearch.items[0].path, 'packages/core/src/index.ts');

  // Pagination on search
  const page1 = await fetch(base + '/search?q=index&limit=1&offset=0').then(r => r.json()) as SearchResponse;
  assert.equal(page1.items.length, 1);
  assert.equal(page1.nextOffset, 1);
  const page2 = await fetch(base + '/search?q=index&limit=1&offset=1').then(r => r.json()) as SearchResponse;
  assert.equal(page2.items.length, 1);
  assert.notEqual(page2.items[0].entityId, page1.items[0].entityId);

  // Direct file matching: packages/app/src/index.ts only has L16 top-level call, NOT boot's calls
  const fileRelations = await fetch(base + '/relations/' + appIndex.id).then(r => r.json()) as RelationsResponse;
  assert.equal(fileRelations.items.length, 1);
  assert.equal(fileRelations.items[0].from.entityId, appIndex.id);
  assert.equal(fileRelations.items[0].to.entityId, normalize.id);
  assert.equal(fileRelations.items[0].locations[0].startLine, 16);

  // Upstream & downstream + cycle + pagination on normalize
  const normIn1 = await fetch(base + '/relations/' + normalize.id + '?direction=in&limit=2&offset=0').then(r => r.json()) as RelationsResponse;
  assert.equal(normIn1.items.length, 2);
  assert.equal(normIn1.nextOffset, 2);
  const normIn2 = await fetch(base + '/relations/' + normalize.id + '?direction=in&limit=2&offset=2').then(r => r.json()) as RelationsResponse;
  assert.equal(normIn2.items.length, 2);
  assert.equal(normIn2.nextOffset, null);
  const callers = [...normIn1.items, ...normIn2.items].map(item => item.from.entityId);
  assert.ok(callers.includes(boot.id));
  assert.ok(callers.includes(appIndex.id));
  assert.ok(callers.includes(format.id));

  // Error state during detail generation returns 500 DETAIL_FAILED
  const failedServer = await createAtlasServer(staticRoot);
  t.after(() => failedServer.close());
  failedServer.publishOverview(input, overview, layout);
  failedServer.fail(new Error('detail boom'));
  const failedBase = failedServer.origin + '/api/v1/snapshots/' + overview.snapshotId;
  const failedSearch = await fetch(failedBase + '/search?q=normalize');
  assert.equal(failedSearch.status, 500);
  assert.equal((await failedSearch.json()).error.code, 'DETAIL_FAILED');
});
