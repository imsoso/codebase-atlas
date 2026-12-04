import type { FileDetail, ModuleDetail, Overview, SourceWindow } from '../../../packages/graph-schema/src/index.ts';
import type { TourResult } from '../../../packages/tour/src/index.ts';

export type Status = {
  state: 'loading' | 'overview-ready' | 'ready' | 'error';
  stage: string;
  progress: number;
  snapshotId?: string;
  diagnosticCount: number;
  error?: { code: string; message: string };
  diagnostics?: { code: string; message: string }[];
};

export class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function get<T>(path: string): Promise<T> {
  const response = await fetch('/api/v1/' + path, { cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) throw new RequestError(body.error?.message ?? '请求失败', response.status);
  return body as T;
}

const endpoint = (id: string, path: string) => 'snapshots/' + encodeURIComponent(id) + '/' + path;
export const atlas = {
  status: () => get<Status>('status'),
  overview: (id: string) => get<Overview>(endpoint(id, 'overview')),
  module: (id: string, module: string) => get<ModuleDetail>(endpoint(id, 'modules/' + encodeURIComponent(module))),
  file: (id: string, file: string) => get<FileDetail>(endpoint(id, 'files/' + encodeURIComponent(file))),
  source: (id: string, file: string, line: number, end?: number) =>
    get<SourceWindow>(endpoint(id, 'source/' + encodeURIComponent(file) + '?line=' + line + (end && end > line ? '&end=' + end : ''))),
  tour: (id: string) => get<TourResult>(endpoint(id, 'tour')),
};

export const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
