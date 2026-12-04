#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { analyzerVersion } from '../../../packages/analyzer-ts/src/index.ts';
import { codeExtension, layoutVersion, schemaVersion } from '../../../packages/graph-schema/src/index.ts';
import type { Changes, FullGraph, MapLayout, Overview, OverviewGraph } from '../../../packages/graph-schema/src/index.ts';
import { agentsTour } from '../../../demos/openai-agents.ts';
import { compare, markSymbols } from './changes.ts';
import { AtlasError, errorInfo } from './errors.ts';
import { githubUrl, isRemoteRef, prepareInput, stopGit } from './input.ts';
import type { Input } from './input.ts';
import { createAtlasServer } from './server.ts';
import { hash, readCache, removeTemporaryFiles, writeCache } from './storage.ts';
import type { WorkerMessage } from './worker.ts';

const help = `Usage: codebase-atlas <directory|github-url> [--ref <ref>] [--base <ref>] [--no-open] [--json]

Explore TypeScript, JavaScript, React Native, Swift, Objective-C, Kotlin and Java.
A local directory defaults to its working files. Specify --ref to read a Git commit.
Public GitHub URLs default to HEAD. Remote refs accept full SHAs, refs/heads/* and refs/tags/*.
--base compares directly against another Git ref and requires --ref.
--no-open prints the viewer URL without launching the browser.
--json prints the complete snapshot; progress and diagnostics go to stderr.
`;

type Settings = { value: string; ref?: string; base?: string; noOpen: boolean; json: boolean };
type GraphPair = { overview: OverviewGraph; full: FullGraph };
type LayoutPair = { overview: MapLayout; full: MapLayout };

function argumentsFor(args: string[]): Settings | undefined {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) return undefined;
  const result: Settings = { value: '', noOpen: false, json: false };
  const seen = new Set<string>();
  let positional = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--' && !positional) { positional = true; continue; }
    if (arg.startsWith('-') && !positional) {
      if (seen.has(arg)) throw new AtlasError('INVALID_ARGUMENT', 'Repeated option: ' + arg);
      seen.add(arg);
      if (arg === '--json') result.json = true;
      else if (arg === '--no-open') result.noOpen = true;
      else if (arg === '--ref' || arg === '--base') {
        const value = args[++i];
        if (!value || value.startsWith('-')) throw new AtlasError('INVALID_ARGUMENT', 'Missing value for ' + arg);
        if (arg === '--ref') result.ref = value;
        else result.base = value;
      } else throw new AtlasError('INVALID_ARGUMENT', 'Unknown option: ' + arg);
    } else if (result.value || !arg) throw new AtlasError('INVALID_ARGUMENT', 'Expected a single input directory or GitHub URL');
    else result.value = arg;
  }
  if (!result.value) throw new AtlasError('INVALID_ARGUMENT', 'Missing input directory or GitHub URL');
  if (result.base && !result.ref) throw new AtlasError('INVALID_ARGUMENT', '--base requires --ref');
  const isUrl = /^[a-z][a-z\d+.-]*:\/\//i.test(result.value);
  if (isUrl && !githubUrl(result.value)) throw new AtlasError('INVALID_ARGUMENT', 'Only https://github.com/owner/repo repository URLs are supported');
  if (isUrl && [result.base, result.ref].some(ref => ref && !isRemoteRef(ref))) {
    throw new AtlasError('INVALID_ARGUMENT', 'Remote refs must be a full SHA, refs/heads/*, or refs/tags/*');
  }
  return result;
}

function openBrowser(origin: string) {
  const [command, ...args] = process.platform === 'darwin' ? ['open', origin]
    : process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler', origin] : ['xdg-open', origin];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  const notice = () => console.error('Browser could not be opened automatically. Open ' + origin);
  child.once('error', notice);
  child.once('exit', code => { if (code) notice(); });
  child.unref();
}

function configuredTour(input: Input) {
  const scope = input.repository.scope;
  const text = input.texts[scope === '.' ? '.codebase-atlas.json' : scope + '/.codebase-atlas.json'];
  if (text !== undefined) {
    try { return (JSON.parse(text) as { tour?: unknown }).tour; }
    catch { return null; }
  }
  if (input.repository.github === agentsTour.repository && input.repository.headSha === agentsTour.sha) return agentsTour;
}

function summarise(overview: OverviewGraph, input: Input, changes?: Changes): Overview['changeSummary'] {
  if (!changes) return undefined;
  const modules: Record<string, number> = {};
  const unplaced: NonNullable<Overview['changeSummary']>['unplaced'] = [];
  const groups = [...overview.modules].sort((a, b) => b.path.length - a.path.length);
  for (const file of Object.values(changes.files)) {
    const group = groups.find(module => module.path === overview.repository.scope || file.path.startsWith(module.path + '/'));
    if (group && file.status !== 'deleted' && codeExtension.test(file.path) && Object.hasOwn(input.texts, file.path)) {
      modules[group.id] = (modules[group.id] ?? 0) + file.added + file.deleted;
    } else unplaced.push(file);
  }
  return { modules, unplaced };
}

const staticRoot = fileURLToPath(new URL('./viewer/', import.meta.url));
let server: Awaited<ReturnType<typeof createAtlasServer>> | undefined;
let activeWorker: Worker | undefined;
let stopped = false;

async function stop() {
  if (stopped) return;
  stopped = true;
  stopGit();
  await Promise.allSettled([server?.close(), activeWorker?.terminate(), removeTemporaryFiles()]);
}

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());

async function run(settings: Settings) {
  if (!settings.json) {
    server = await createAtlasServer(staticRoot);
    if (stopped) { await server.close(); return; }
    console.log(server.origin);
    if (!settings.noOpen) openBrowser(server.origin);
  }

  const progress = (stage: string, fraction: number) => {
    server?.progress(stage, fraction);
    console.error('[atlas] ' + stage);
  };
  progress('input', .06);
  const input = await prepareInput(settings.value, settings.ref, stage => progress(stage, stage === 'scan' ? .19 : .12));
  if (stopped) return;
  const graphKey = hash(input.identity, input.repository.scope, input.fingerprint, input.repository.mode,
    JSON.stringify(input.diagnostics), analyzerVersion, String(schemaVersion));
  const layoutKey = hash(graphKey, String(layoutVersion));
  const snapshotId = 'snapshot-' + graphKey.slice(0, 24);
  // Comparison belongs to this invocation, even when both target caches hit.
  const comparisonRun = compare(input, settings.base);
  const [cachedGraph, cachedLayout] = await Promise.all([
    readCache<GraphPair>('graph', graphKey), readCache<LayoutPair>('layout', layoutKey),
  ]);

  async function publishOverview(graph: OverviewGraph, layout: MapLayout) {
    const current = await comparisonRun;
    if (stopped) return;
    const overview: OverviewGraph = {
      ...graph, repository: input.repository, comparison: current.comparison,
      diagnostics: current.diagnostic ? [...graph.diagnostics, current.diagnostic] : graph.diagnostics,
    };
    server?.publishOverview(input, overview, layout, summarise(overview, input, current.changes));
  }

  async function publishFull(graph: FullGraph, layout: MapLayout) {
    const current = await comparisonRun;
    if (stopped) return;
    const full: FullGraph = { ...graph, repository: input.repository, comparison: current.comparison,
      diagnostics: current.diagnostic ? [...graph.diagnostics, current.diagnostic] : graph.diagnostics };
    if (current.changes) {
      full.changes = current.changes;
      markSymbols(full, current.changes);
    }
    if (settings.json) process.stdout.write(JSON.stringify(full) + '\n');
    else server?.publishFull(full, layout, configuredTour(input));
    console.error('[atlas] ready · ' + full.files.length + ' files · ' + full.edges.length + ' edges · ' + full.diagnostics.length + ' diagnostics');
    if (current.diagnostic) console.error('[atlas] ' + current.diagnostic.code + ': ' + current.diagnostic.message);
  }

  if (cachedGraph?.full.snapshotId === snapshotId && cachedLayout?.full.snapshotId === snapshotId) {
    progress('graph-cache-hit', .7);
    await publishOverview(cachedGraph.overview, cachedLayout.overview);
    await publishFull(cachedGraph.full, cachedLayout.full);
    return;
  }

  await new Promise<void>((resolve, reject) => {
    if (stopped) { resolve(); return; }
    const worker = new Worker(new URL('./worker.js', import.meta.url), {
      workerData: { input: { repository: input.repository, texts: input.texts, snapshotId }, diagnostics: input.diagnostics },
    });
    activeWorker = worker;
    let overview: GraphPair['overview'] | undefined;
    let overviewLayout: LayoutPair['overview'] | undefined;
    let sequence = Promise.resolve();
    worker.on('message', (message: WorkerMessage) => {
      sequence = sequence.then(async () => {
        if (stopped) return;
        if (message.type === 'progress') progress(message.stage, message.progress);
        else if (message.type === 'error') throw new AtlasError(message.error.code, message.error.message, 500);
        else if (message.type === 'overview') {
          overview = message.graph;
          overviewLayout = message.layout;
          await publishOverview(overview, overviewLayout);
        } else {
          if (!overview || !overviewLayout) throw new Error('Analysis ended before overview was published');
          await publishFull(message.graph, message.layout);
          const writes = await Promise.allSettled([
            writeCache('graph', graphKey, { overview, full: message.graph }),
            writeCache('layout', layoutKey, { overview: overviewLayout, full: message.layout }),
          ]);
          if (writes.some(write => write.status === 'rejected') && !stopped) console.error('[atlas] Cache could not be written');
        }
      });
      void sequence.catch(reject);
    });
    worker.once('error', reject);
    worker.once('exit', code => {
      activeWorker = undefined;
      if (code && !stopped) reject(new Error('Analysis worker exited with code ' + code));
      else void sequence.then(resolve, reject);
    });
  });
}

let settings: Settings | undefined;
try {
  settings = argumentsFor(process.argv.slice(2));
  if (!settings) process.stdout.write(help);
} catch (error) {
  console.error(errorInfo(error).message + '\nRun codebase-atlas --help for usage.');
  process.exitCode = 2;
}
if (settings) {
  try {
    await run(settings);
  } catch (error) {
    if (!stopped) {
      const info = errorInfo(error);
      server?.fail(error);
      console.error('[atlas] ' + info.code + ': ' + info.message);
      process.exitCode = 1;
      if (!server?.hasOverview && (!process.stdout.isTTY || settings.noOpen || !server)) await stop();
    }
  }
}
