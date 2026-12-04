import type {
  FileDetail, ModuleDetail, Overview, RelationDirection, RelationKind, RelationsResponse, SearchResponse, SourceWindow,
} from '../../../packages/graph-schema/src/index.ts';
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
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/v1/' + path, { cache: 'no-store', signal });
  const body = await response.json();
  if (!response.ok) throw new RequestError(body.error?.message ?? '请求失败', response.status, body.error?.code);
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
  search: (id: string, q: string, options?: { limit?: number; offset?: number; signal?: AbortSignal }) => {
    const params = new URLSearchParams({ q });
    if (options?.limit !== undefined) params.set('limit', String(options.limit));
    if (options?.offset !== undefined) params.set('offset', String(options.offset));
    return get<SearchResponse>(endpoint(id, 'search?' + params.toString()), options?.signal);
  },
  relations: (id: string, entityId: string, options?: {
    direction?: RelationDirection;
    kinds?: RelationKind[];
    limit?: number;
    offset?: number;
    signal?: AbortSignal;
  }) => {
    const params = new URLSearchParams();
    if (options?.direction) params.set('direction', options.direction);
    for (const kind of options?.kinds ?? []) params.append('kind', kind);
    if (options?.limit !== undefined) params.set('limit', String(options.limit));
    if (options?.offset !== undefined) params.set('offset', String(options.offset));
    const query = params.toString();
    return get<RelationsResponse>(endpoint(id, 'relations/' + encodeURIComponent(entityId) + (query ? '?' + query : '')), options?.signal);
  },
  tour: (id: string) => get<TourResult>(endpoint(id, 'tour')),
};

export const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
