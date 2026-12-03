import { Runner, type Options } from '@atlas-demo/core';
import { normalize } from '@core/run.js';
import { absent } from '@missing/absent';

export function boot(options: Options) {
  return new Runner(normalize(options.input));
}

export async function lazy() {
  return import('@atlas-demo/core/run');
}

export { absent };
export * as sdk from '@atlas-demo/core';

export const prepared = normalize('first');
export function deferred(callback: typeof normalize) {
  return callback('deferred');
}
