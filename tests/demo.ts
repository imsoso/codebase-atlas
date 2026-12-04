import { spawn } from 'node:child_process';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import type { Browser, Page } from 'playwright';
import type { FullGraph } from '../packages/graph-schema/src/index.ts';
import { demoRef, demoRepository } from '../demos/openai-agents.ts';
import { canvasReady, launchChrome } from './chrome.ts';
import { encodeDemoVideos } from './demo-video.ts';
import { cli, exec, outputDirectory, startCli, temp } from './helpers.ts';

const viewport = { width: 1920, height: 1080 };
const duration = 15000;
const fixedArgs = ['--ref', demoRef];
const delay = (time: number) => new Promise<void>(resolve => setTimeout(resolve, Math.max(0, time)));
const round = (value: number) => Math.round(value * 100) / 100;

function timedIndex(env: NodeJS.ProcessEnv) {
  const started = performance.now();
  const child = spawn(process.execPath, [cli, demoRepository, ...fixedArgs, '--json'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const output: Buffer[] = [];
  const stamps: Record<string, number> = {};
  let overlap = '';
  let diagnostics = '';
  child.stdout.on('data', chunk => output.push(chunk));
  child.stderr.on('data', chunk => {
    const text = String(chunk);
    diagnostics += text;
    const lines = (overlap + text).split('\n');
    overlap = lines.pop()!;
    for (const line of lines) {
      const stage = /^\[atlas\] ([a-z-]+)/.exec(line)?.[1];
      if (stage) stamps[stage] = round(performance.now() - started);
    }
  });
  return new Promise<{ stamps: Record<string, number>; graph: FullGraph; total: number }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      if (code || !stamps.ready) {
        reject(new Error(diagnostics || 'Analysis exited without a timing trace'));
        return;
      }
      resolve({ stamps, graph: JSON.parse(Buffer.concat(output).toString()), total: round(performance.now() - started) });
    });
  });
}

async function overviewSamples(browser: Browser, env: NodeJS.ProcessEnv, cache: string, artifacts: string) {
  const samples = [];
  for (let i = 0; i < 5; i++) {
    await Promise.all(['graph', 'layout'].map(folder => rm(join(cache, folder), { recursive: true, force: true })));
    const viewer = await startCli(demoRepository, fixedArgs, env);
    const page = await browser.newPage({ viewport });
    try {
      await page.goto(viewer.origin, { waitUntil: 'commit' });
      await canvasReady(page, 'modules');
      const measurement = await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
        const canvas = document.querySelector('canvas')!;
        return {
          elapsedMs: performance.now() - navigation.responseStart,
          responseStartMs: navigation.responseStart,
          visibleLabels: canvas.dataset.labels?.split('|').filter(Boolean).length ?? 0,
        };
      });
      samples.push(measurement);
      if (i === 0) await page.screenshot({ path: join(artifacts, '04-openai-overview.png') });
      await viewer.ready();
    } finally {
      await page.close();
      await viewer.stop();
    }
  }
  return samples;
}

async function play(page: Page) {
  await page.getByRole('button', { name: /^(播放|重播)导览$/ }).click();
  await page.getByRole('button', { name: '重播导览' }).waitFor({ timeout: 25000 });
  await page.locator('.code-line.active[data-line="627"]').getByText(/export class Runner/).waitFor();
}

function frameIntervals(page: Page) {
  return page.evaluate(milliseconds => new Promise<number[]>(resolve => {
    const button = document.querySelector<HTMLButtonElement>('.top-actions .primary')!;
    button.addEventListener('click', () => {
      const values: number[] = [];
      let start: number | undefined;
      let previous: number | undefined;
      function tick(time: number) {
        start ??= time;
        if (previous !== undefined) values.push(time - previous);
        previous = time;
        if (time - start < milliseconds) requestAnimationFrame(tick);
        else resolve(values);
      }
      requestAnimationFrame(tick);
    }, { once: true });
  }), duration);
}

async function tourSamples(browser: Browser, env: NodeJS.ProcessEnv, artifacts: string) {
  const viewer = await startCli(demoRepository, fixedArgs, env);
  try {
    const page = await browser.newPage({ viewport });
    await page.goto(viewer.origin);
    await canvasReady(page, 'modules');
    await play(page);
    const runs = [];
    for (let i = 0; i < 3; i++) {
      const samples = frameIntervals(page);
      await play(page);
      const intervals = await samples;
      const sorted = [...intervals].sort((a, b) => a - b);
      runs.push({ intervalsMs: intervals, frames: intervals.length, p95Ms: sorted[Math.ceil(sorted.length * .95) - 1] });
    }
    await page.screenshot({ path: join(artifacts, '05-openai-runner.png') });
    await page.close();
    return runs;
  } finally {
    await viewer.stop();
  }
}

async function terminal(page: Page) {
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;background:#101922;color:#e4ebf0;font:22px system-ui;height:100vh;display:grid;place-content:center}
    section{width:min(1450px,86vw);border:1px solid #405361;border-radius:15px;background:#15232f;box-shadow:0 30px 85px #081118;overflow:hidden}
    header{padding:20px 27px;border-bottom:1px solid #405361;color:#a6bbc8;font:18px monospace} b{color:#9be8ca}
    pre{height:140px;margin:0;padding:32px 27px;color:#e4ebf0;font:22px/1.5 monospace;white-space:pre-wrap;overflow-wrap:anywhere}
    h1{margin:0 0 28px;color:#e4ebf0;font-size:48px;letter-spacing:-1px} small{display:block;color:#9bb5c4;margin-top:20px}
  </style><main><h1>15 秒读懂一个 Agent SDK 的入口</h1><section><header><b>●</b> &nbsp; Codebase Atlas</header><pre id="command"></pre></section><small>TypeScript 架构地图</small></main>`);
  await page.evaluate(command => {
    const target = document.querySelector('#command')!;
    const start = performance.now();
    function type(now: number) {
      const progress = Math.min(1, (now - start) / 1700);
      target.textContent = '$ ' + command.slice(0, Math.floor(command.length * progress)) + '▌';
      if (progress < 1) requestAnimationFrame(type);
    }
    requestAnimationFrame(type);
  }, 'node apps/cli/dist/cli.js ' + demoRepository + ' --ref ' + demoRef);
}

async function record(browser: Browser, env: NodeJS.ProcessEnv, artifacts: string, cache: string) {
  await Promise.all(['graph', 'layout'].map(folder => rm(join(cache, folder), { recursive: true, force: true })));
  const work = await temp(undefined, 'atlas frames ');
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const session = await page.context().newCDPSession(page);
  const frames: { file: string; ms: number; write: Promise<void> }[] = [];
  let viewer: Awaited<ReturnType<typeof startCli>> | undefined;
  let encoded = false;
  try {
    await session.send('Emulation.setVisibleSize', viewport);
    await terminal(page);
    const started = performance.now();
    session.on('Page.screencastFrame', frame => {
      void session.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => undefined);
      const file = 'frame-' + String(frames.length).padStart(5, '0') + '.jpg';
      frames.push({ file, ms: performance.now() - started, write: writeFile(join(work, file), Buffer.from(frame.data, 'base64')) });
    });
    await session.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: viewport.width, maxHeight: viewport.height, everyNthFrame: 1 });
    const at = (ms: number) => delay(started + ms - performance.now());
    await at(2500);
    viewer = await startCli(demoRepository, fixedArgs, env);
    await page.goto(viewer.origin, { waitUntil: 'commit' });
    await canvasReady(page, 'modules');
    await page.getByRole('button', { name: '播放导览' }).waitFor();
    await at(6000);
    await page.getByRole('button', { name: '播放导览' }).click();
    const tourStart = performance.now() - started;
    await page.getByRole('button', { name: '重播导览' }).waitFor({ timeout: 25000 });
    await page.locator('.code-line.active[data-line="627"]').getByText(/export class Runner/).click();
    const finalFrame = join(work, 'source.png');
    await page.screenshot({ path: finalFrame });
    const tourEnd = performance.now() - started;
    await at(tourEnd + 600);
    await page.getByRole('button', { name: '回到全景' }).click();
    await page.evaluate(() => {
      const card = document.createElement('div');
      Object.assign(card.style, { position: 'fixed', bottom: '123px', left: '50%', transform: 'translateX(-50%)',
        padding: '20px 30px', background: '#14242e', color: '#d6f3e9', border: '1px solid #587e76', borderRadius: '10px',
        boxShadow: '0 8px 30px #111921', zIndex: '9', font: 'bold 24px system-ui', textAlign: 'center' });
      card.textContent = '在本地打开你的仓库';
      const command = document.createElement('code');
      command.textContent = 'node apps/cli/dist/cli.js .';
      Object.assign(command.style, { display: 'block', fontSize: '17px', marginTop: '8px', color: '#9be8ca' });
      card.append(command);
      document.body.append(card);
    });
    const endCard = performance.now() - started;
    const endTime = endCard + 4250;
    await at(endTime);
    await session.send('Page.stopScreencast');
    assert.ok(frames.length >= 35, 'Chrome must provide frames across the tour');
    await Promise.all(frames.map(frame => frame.write));
    const concat = ['ffconcat version 1.0'];
    frames.forEach((frame, i) => {
      concat.push("file '" + frame.file + "'");
      concat.push('duration ' + (Math.max(1, (frames[i + 1]?.ms ?? endTime) - (i === 0 ? 0 : frame.ms)) / 1000).toFixed(4));
    });
    concat.push("file '" + frames.at(-1)!.file + "'");
    const trace = join(work, 'frames.ffconcat');
    await writeFile(trace, concat.join('\n') + '\n');
    const raw = join(work, 'capture.mp4');
    await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '1', '-i', trace,
      '-t', (endTime / 1000).toFixed(3), '-vf',
      'fps=30,scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0x101922,setsar=1',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '17', '-pix_fmt', 'yuv420p', raw], { timeout: 120000 });
    const timeline = { openingEnd: 2.5, tourStart: tourStart / 1000, tourEnd: tourEnd / 1000, endCard: endCard / 1000 };
    await encodeDemoVideos(raw, finalFrame, artifacts, timeline);
    encoded = true;
    return { frames: frames.length, timeline };
  } finally {
    await page.close();
    await viewer?.stop();
    if (encoded || !frames.length) await rm(work, { recursive: true, force: true });
    else console.error('Raw recording frames retained at ' + work);
  }
}

const artifacts = await outputDirectory();
const cache = await temp(undefined, 'atlas demo cache ');
const env = { ...process.env, CODEBASE_ATLAS_CACHE: cache };
const browser = await launchChrome();
try {
  const seed = process.env.ATLAS_DEMO_SEED_CACHE;
  const previousPath = join(artifacts, 'performance.json');
  const previous = seed ? JSON.parse(await readFile(previousPath, 'utf8')) as {
    repository: string; sha: string; cold: Record<string, unknown>; measuredAt: string;
  } : undefined;
  if (seed) {
    if (previous?.repository !== demoRepository || previous.sha !== demoRef || !previous.cold) {
      throw new Error('The seed cache requires saved cold timings for this exact repository and commit');
    }
    await cp(join(seed, 'objects'), join(cache, 'objects'), { recursive: true });
  }
  console.log(seed ? 'Using the pinned source cache and previously recorded cold download…' : 'Measuring cold download and indexing…');
  const cold = await timedIndex(env);
  const system = await browser.newBrowserCDPSession();
  const device = await system.send('SystemInfo.getInfo');
  const coldTimings = {
    processTotalMs: cold.total,
    gitFetchMs: round(cold.stamps.scan - cold.stamps.fetch),
    scanMs: round(cold.stamps.parse - cold.stamps.scan),
    indexAndLayoutMs: round(cold.stamps.ready - cold.stamps.parse),
    stagesMs: cold.stamps,
  };
  console.log('Sampling five first overviews…');
  const overviews = await overviewSamples(browser, env, cache, artifacts);
  console.log('Warming up and sampling three full tours…');
  const tours = await tourSamples(browser, env, artifacts);
  const median = overviews.map(item => item.elapsedMs).sort((a, b) => a - b)[2];
  const path = join(artifacts, 'performance.json');
  const report = {
    repository: demoRepository, sha: demoRef, measuredAt: new Date().toISOString(),
    scale: { files: cold.graph.files.length, modules: cold.graph.modules.length, edges: cold.graph.edges.length, symbols: cold.graph.symbols.length },
    device: { model: os.cpus()[0]?.model, arch: os.arch(), system: os.type() + ' ' + os.release(), memoryGB: round(os.totalmem() / 2 ** 30),
      browser: browser.version(), gpu: device.gpu.devices[0]?.deviceString, renderer: device.gpu.auxAttributes?.glRenderer, viewport },
    cold: previous?.cold ?? coldTimings, ...(previous && { coldMeasuredAt: previous.measuredAt }), overviews, overviewMedianMs: median, tours,
    budgets: { firstOverviewMs: 3000, tourFrameP95Ms: 25,
      firstOverviewMet: median <= 3000, tourMet: tours.every(tour => tour.p95Ms <= 25) },
  };
  await writeFile(path, JSON.stringify(report, null, 2) + '\n');
  console.log('Recording the 30-second demo and the 15-second tour…');
  const video = await record(browser, env, artifacts, cache);
  await writeFile(path, JSON.stringify({ ...report, video }, null, 2) + '\n');
  console.log(JSON.stringify({ overviewMedianMs: round(median), tourP95Ms: tours.map(tour => round(tour.p95Ms)), ...video }));
} finally {
  await browser.close();
  await rm(cache, { recursive: true, force: true });
}
