import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { TestContext } from 'node:test';
import type { FullGraph, OverviewGraph } from '../packages/graph-schema/src/index.ts';
import { analyze } from '../packages/analyzer-ts/src/index.ts';
import { prepareInput } from '../apps/cli/src/input.ts';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const cli = join(root, 'apps/cli/dist/cli.js');
export const fixtures = join(root, 'tests/fixtures');
export const results = resolve(process.env.ATLAS_TEST_RESULTS || join(root, 'test-results'));
export const exec = promisify(execFile);

export async function temp(t: TestContext | undefined, name = 'atlas test ') {
  const directory = await mkdtemp(join(tmpdir(), name));
  t?.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

export async function fixture(t: TestContext | undefined, name: string) {
  const directory = await temp(t, 'atlas ' + name + ' 测试 ');
  await cp(join(fixtures, name), directory, { recursive: true });
  return directory;
}

export async function graphs(directory: string, ref?: string) {
  const input = await prepareInput(directory, ref);
  let overview: OverviewGraph | undefined;
  let full: FullGraph | undefined;
  for await (const event of analyze(input, { diagnostics: input.diagnostics })) {
    if (event.type === 'overview') overview = event.graph;
    if (event.type === 'full') full = event.graph;
  }
  return { input, overview: overview!, full: full! };
}

export function runJson(input: string, args: string[] = [], env: NodeJS.ProcessEnv = process.env) {
  return exec(process.execPath, [cli, input, ...args, '--json'], { env, maxBuffer: 64 * 1024 * 1024, timeout: 110000 }).then(result => ({
    graph: JSON.parse(result.stdout) as FullGraph,
    stderr: result.stderr,
  }));
}

export function stopChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Child did not stop gracefully')); }, 6000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    child.kill('SIGTERM');
  });
}

export async function startCli(input: string, args: string[] = [], env: NodeJS.ProcessEnv = process.env, bin = cli, cwd = root, invokeBin = false) {
  const child = spawn(invokeBin ? bin : process.execPath, [...(invokeBin ? [] : [bin]), input, '--no-open', ...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', bytes => { errors += String(bytes); });
  const origin = await new Promise<string>((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('CLI did not publish a viewer URL: ' + errors)); }, 30000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error('CLI exited ' + code + ': ' + errors)); });
    child.stdout.on('data', bytes => {
      output += String(bytes);
      const url = /^http:\/\/127\.0\.0\.1:\d+$/m.exec(output)?.[0];
      if (url) { clearTimeout(timer); resolve(url); }
    });
  });
  const get = async <T>(path: string) => {
    const response = await fetch(origin + '/api/v1/' + path);
    const body = await response.json();
    if (!response.ok) throw new Error(path + ': ' + JSON.stringify(body));
    return body as T;
  };
  const ready = async () => {
    const until = Date.now() + 30000;
    while (Date.now() < until) {
      const status = await get<{ state: string; snapshotId?: string; error?: unknown }>('status');
      if (status.state === 'ready') return 'snapshots/' + status.snapshotId;
      if (status.state === 'error') throw new Error(JSON.stringify(status.error));
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw new Error('CLI did not finish analysis: ' + errors);
  };
  return { child, origin, get, ready, stderr: () => errors, stop: () => stopChild(child) };
}

export async function outputDirectory(path = results) {
  await mkdir(path, { recursive: true });
  return path;
}
