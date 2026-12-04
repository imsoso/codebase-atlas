import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { git, prepareInput } from '../apps/cli/src/input.ts';
import { fixture, graphs, temp } from './helpers.ts';

test('indexes workspace exports, dependency evidence and confirmed calls from editable files', async t => {
  const directory = await fixture(t, 'workspace');
  const { overview, full } = await graphs(directory);
  const app = full.files.find(file => file.path === 'packages/app/src/index.ts')!;
  const entry = full.files.find(file => file.path === 'packages/core/src/index.ts')!;
  const implementation = full.files.find(file => file.path === 'packages/core/src/run.ts')!;
  const shared = full.files.find(file => file.path === 'packages/shared/src/index.ts')!;
  const commonJs = full.files.find(file => file.path === 'scripts/check.cjs')!;
  const runner = full.symbols.find(symbol => symbol.name === 'Runner')!;
  const normalize = full.symbols.filter(symbol => symbol.name === 'normalize');
  const boot = full.symbols.find(symbol => symbol.name === 'boot')!;
  assert.equal(overview.snapshotId, full.snapshotId);
  assert.deepEqual(overview.modules, full.modules);
  assert.deepEqual(full.modules.map(module => module.path), ['packages/app', 'packages/core', 'packages/shared', 'scripts']);
  assert.ok(full.modules.some(module => module.name === '@atlas-demo/core'));
  assert.equal(runner.fileId, implementation.id);
  assert.equal(runner.declaration.startLine, 10);
  assert.ok(entry.exportedSymbolIds.includes(runner.id));
  assert.ok(implementation.exportedSymbolIds.includes(runner.id));
  assert.equal(normalize.length, 1);
  assert.equal(normalize[0].declaration.startLine, 6);
  const edge = (kind: string, from: string, to: string) => full.edges.find(edge => edge.kind === kind && edge.fromId === from && edge.toId === to);
  assert.ok(edge('import', app.id, entry.id));
  assert.deepEqual(edge('import', app.id, implementation.id)?.locations.map(location => location.startLine), [2, 10]);
  assert.ok(edge('typeImport', entry.id, shared.id));
  assert.equal(edge('reexport', entry.id, implementation.id)?.locations[0].startLine, 1);
  assert.ok(edge('staticCall', boot.id, runner.id));
  assert.ok(edge('staticCall', boot.id, normalize[0].id));
  assert.ok(edge('staticCall', app.id, normalize[0].id));
  const deferred = full.symbols.find(symbol => symbol.name === 'deferred')!;
  assert.ok(!edge('staticCall', deferred.id, normalize[0].id));
  assert.equal(edge('import', commonJs.id, shared.id)?.locations[0].startLine, 1);
  assert.equal(edge('import', commonJs.id, implementation.id), undefined);
  assert.ok(full.diagnostics.some(item => item.code === 'UNRESOLVED_IMPORT' && item.message.includes('@missing/absent')));
  const unicode = full.files.find(file => file.path.endsWith('unicode.ts'))!;
  const unicodeEdge = edge('reexport', unicode.id, entry.id)!;
  assert.equal(unicodeEdge.locations[0].startColumn, "const 说明 = '😀'; ".length + 1);
  assert.equal(full.symbols.find(symbol => symbol.name === 'greeting')?.declaration.startLine, 2);
  const evidence = new Set(overview.evidenceFiles.map(file => file.id));
  assert.ok(overview.aggregateEdges.length > 0);
  for (const location of overview.aggregateEdges.flatMap(edge => edge.locations)) assert.ok(evidence.has(location.fileId));
  const second = await graphs(directory);
  assert.deepEqual(second.full, full);
});

test('Git ignore rules use the true root while aliases, symlinks and sources stay inside the selected directory', async t => {
  const directory = await temp(t);
  await git(directory, ['init', '-q']);
  await mkdir(join(directory, 'inside'));
  await mkdir(join(directory, 'inside/ignored'));
  await mkdir(join(directory, 'inside/dist'));
  await writeFile(join(directory, '.gitignore'), '/inside/ignored/\n');
  await writeFile(join(directory, 'secret.ts'), 'export const secret = 4;\n');
  await writeFile(join(directory, 'inside/ignored/private.ts'), 'export const hidden = 1;\n');
  await writeFile(join(directory, 'inside/dist/generated.js'), 'export const generated = 1;\n');
  await symlink(join(directory, 'secret.ts'), join(directory, 'inside/link.ts'));
  await writeFile(join(directory, 'inside/main.ts'), "export { secret } from '../secret.js';\n");
  const { input, full } = await graphs(join(directory, 'inside'));
  assert.equal(input.repository.scope, 'inside');
  assert.deepEqual(full.files.map(file => file.path), ['inside/main.ts']);
  assert.equal(full.edges.length, 0);
  assert.ok(full.diagnostics.some(item => item.code === 'UNRESOLVED_IMPORT'));
});

test('ordinary directories respect nested ignores and recover from malformed source and config', async t => {
  const directory = await temp(t);
  await mkdir(join(directory, 'src'));
  await writeFile(join(directory, '.gitignore'), '*.generated.js\n');
  await writeFile(join(directory, 'src/.gitignore'), '!kept.generated.js\n');
  await writeFile(join(directory, 'src/kept.generated.js'), 'export const kept = 1;');
  await writeFile(join(directory, 'src/drop.generated.js'), 'export const dropped = 1;');
  await writeFile(join(directory, 'src/bad.ts'), 'export const bad = ;');
  await writeFile(join(directory, 'src/tsconfig.json'), '{"extends":"./missing.json"}');
  const { full } = await graphs(directory);
  assert.deepEqual(full.files.map(file => file.path), ['src/bad.ts', 'src/kept.generated.js']);
  assert.ok(full.diagnostics.some(item => item.code.startsWith('TS')));
  assert.ok(full.diagnostics.some(item => item.code === 'MISSING_CONFIG'));
  const empty = await temp(t);
  assert.equal((await graphs(empty)).full.files.length, 0);
  assert.equal((await prepareInput(empty)).repository.mode, 'workspace');
});

test('indexes native mobile sources and traces explicit React Native calls across platforms', async t => {
  const directory = await fixture(t, 'mobile');
  const { overview, full } = await graphs(directory);
  const files = new Map(full.files.map(file => [file.path, file]));
  const byId = new Map(full.files.map(file => [file.id, file]));
  const symbols = new Map(full.symbols.map(symbol => [symbol.id, symbol]));
  const deps = (from: string) => full.edges
    .filter(edge => edge.fromId === files.get(from)?.id && edge.kind === 'import')
    .map(edge => byId.get(edge.toId)?.path).sort();
  assert.deepEqual(deps('src/index.ts'), ['src/Label.ios.ts', 'src/Label.native.ts', 'src/NativeJava.ts', 'src/Platform.android.ts', 'src/Platform.ios.ts']);
  assert.deepEqual(deps('src/Platform.ios.ts'), ['src/Label.ios.ts']);
  assert.deepEqual(deps('src/Platform.android.ts'), ['src/Label.native.ts']);
  assert.deepEqual(deps('ios/Device.swift'), ['ios/Sources/Shared/Label.swift']);
  assert.deepEqual(deps('ios/DeviceBridge.m'), ['ios/Camera.h']);
  assert.deepEqual(deps('android/DeviceModule.kt'), ['android/Value.java']);
  assert.deepEqual(deps('android/JavaDevice.java'), ['android/Value.java']);
  assert.equal(files.get('ios/Device.swift')?.language, 'Swift');
  assert.equal(files.get('ios/Camera.m')?.language, 'Objective-C');
  assert.equal(files.get('android/DeviceModule.kt')?.language, 'Kotlin');
  assert.equal(files.get('android/JavaDevice.java')?.language, 'Java');
  const calls = full.edges.filter(edge => edge.kind === 'nativeBridge').map(edge => {
    const target = symbols.get(edge.toId)!;
    return [symbols.get(edge.fromId)?.name, byId.get(target.fileId)?.path, target.name, edge.locations[0].startLine];
  });
  assert.deepEqual(calls.sort(), [
    ['boot', 'android/DeviceModule.kt', 'ping', 9],
    ['boot', 'android/JavaDevice.java', 'ping', 10],
    ['boot', 'ios/Camera.m', 'capture', 11],
    ['boot', 'ios/Device.swift', 'ping', 9],
  ]);
  assert.equal(full.symbols.find(symbol => symbol.qualifiedName === 'DeviceModule.ping')?.declaration.startLine, 7);
  assert.ok(full.symbols.some(symbol => symbol.qualifiedName === 'Label.name'));
  assert.ok(!full.symbols.some(symbol => symbol.name === 'pretend'));
  const evidence = new Set(overview.evidenceFiles.map(file => file.id));
  for (const edge of overview.aggregateEdges) {
    for (const location of edge.locations) assert.ok(evidence.has(location.fileId));
  }
});
