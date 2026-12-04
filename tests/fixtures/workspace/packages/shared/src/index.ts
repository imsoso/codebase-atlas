import type { Runner } from '@atlas-demo/core';

export type Options = { input: string; previous?: Runner };
export function format(value: string) {
  return value.trim();
}
