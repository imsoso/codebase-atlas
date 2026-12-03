import type { Options } from '@atlas-demo/shared';
import { format } from '@atlas-demo/shared';

export function normalize(value: string): string;
export function normalize(value: number): string;
export function normalize(value: string | number) {
  return format(String(value));
}

export class Runner {
  constructor(readonly input: string) {}

  run(options: Options) {
    return normalize(options.input);
  }
}
