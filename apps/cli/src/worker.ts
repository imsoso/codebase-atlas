import { parentPort, workerData } from 'node:worker_threads';
import { analyze } from '../../../packages/analyzer-ts/src/index.ts';
import type { FullGraph, MapLayout, OverviewGraph } from '../../../packages/graph-schema/src/index.ts';
import { buildLayout } from '../../../packages/layout/src/index.ts';
import { errorInfo } from './errors.ts';

export type WorkerMessage =
  | { type: 'progress'; stage: string; progress: number }
  | { type: 'overview'; graph: OverviewGraph; layout: MapLayout }
  | { type: 'full'; graph: FullGraph; layout: MapLayout }
  | { type: 'error'; error: ReturnType<typeof errorInfo> };

async function run() {
  let overview: MapLayout | undefined;
  for await (const event of analyze(workerData.input, { diagnostics: workerData.diagnostics })) {
    if (event.type === 'progress') parentPort!.postMessage(event satisfies WorkerMessage);
    else if (event.type === 'overview') {
      parentPort!.postMessage({ type: 'progress', stage: 'layout', progress: .48 } satisfies WorkerMessage);
      overview = await buildLayout(event.graph);
      parentPort!.postMessage({ ...event, layout: overview } satisfies WorkerMessage);
    } else {
      const layout = await buildLayout(event.graph, { overviewLayout: overview });
      parentPort!.postMessage({ ...event, layout } satisfies WorkerMessage);
    }
  }
}

run().catch(error => parentPort!.postMessage({ type: 'error', error: errorInfo(error) } satisfies WorkerMessage));
