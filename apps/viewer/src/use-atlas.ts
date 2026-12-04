import { useCallback, useEffect, useRef, useState } from 'react';
import type { FileDetail, ModuleDetail, Overview, SourceWindow } from '../../../packages/graph-schema/src/index.ts';
import { atlas, errorMessage, RequestError } from './api.ts';
import type { Status } from './api.ts';

type SourceState =
  | { state: 'loading'; fileId: string; line: number }
  | { state: 'error'; fileId: string; line: number; message: string }
  | { state: 'ready'; fileId: string; data: SourceWindow; end?: number };

export function useAtlas() {
  const [status, setStatus] = useState<Status>({ state: 'loading', stage: 'input', progress: 0, diagnosticCount: 0 });
  const [overview, setOverview] = useState<Overview>();
  const [revision, setRevision] = useState(0);
  const [detailError, setDetailError] = useState('');
  const [source, setSource] = useState<SourceState>();
  const loaded = useRef({ modules: new Map<string, ModuleDetail>(), files: new Map<string, FileDetail>() });
  const pending = useRef({ modules: new Map<string, Promise<ModuleDetail | undefined>>(), files: new Map<string, Promise<FileDetail | undefined>>() });
  const sourceRequest = useRef(0);
  const snapshot = useRef<string | undefined>(undefined);
  const currentStatus = useRef(status);

  useEffect(() => {
    let ended = false;
    let timeout: number;
    let failures = 0;
    async function refresh() {
      if (ended) return;
      try {
        const next = await atlas.status();
        if (ended) return;
        if (next.snapshotId && (next.snapshotId !== snapshot.current || next.state === 'ready' && currentStatus.current.state === 'overview-ready')) {
          const map = await atlas.overview(next.snapshotId);
          if (ended) return;
          snapshot.current = next.snapshotId;
          setOverview(map);
        }
        currentStatus.current = next;
        setStatus(next);
        failures = 0;
        if (next.state === 'ready' || next.state === 'error') return;
      } catch (error) {
        if (++failures >= 4) {
          const failed: Status = { ...currentStatus.current, state: 'error', error: { code: 'CONNECTION_FAILED', message: errorMessage(error) } };
          currentStatus.current = failed;
          if (!ended) setStatus(failed);
          return;
        }
      }
      if (!ended) timeout = window.setTimeout(refresh, failures ? 450 : 120);
    }
    void refresh();
    return () => { ended = true; clearTimeout(timeout); };
  }, []);

  const loadModule = useCallback((id: string) => {
    const saved = loaded.current.modules.get(id);
    if (saved) return Promise.resolve(saved);
    const active = pending.current.modules;
    const inFlight = active.get(id);
    if (inFlight) return inFlight;
    if (!snapshot.current || currentStatus.current.state !== 'ready') return Promise.resolve(undefined);
    const request = atlas.module(snapshot.current, id).then(shard => {
      loaded.current.modules.set(id, shard);
      setRevision(value => value + 1);
      return shard;
    }).catch(error => {
      if (!(error instanceof RequestError && error.status === 503)) setDetailError(errorMessage(error));
      return undefined;
    }).finally(() => active.delete(id));
    active.set(id, request);
    return request;
  }, []);

  const loadFile = useCallback((id: string) => {
    const saved = loaded.current.files.get(id);
    if (saved) return Promise.resolve(saved);
    const active = pending.current.files;
    const inFlight = active.get(id);
    if (inFlight) return inFlight;
    if (!snapshot.current || currentStatus.current.state !== 'ready') return Promise.resolve(undefined);
    const request = atlas.file(snapshot.current, id).then(shard => {
      loaded.current.files.set(id, shard);
      setRevision(value => value + 1);
      return shard;
    }).catch(error => {
      if (!(error instanceof RequestError && error.status === 503)) setDetailError(errorMessage(error));
      return undefined;
    }).finally(() => active.delete(id));
    active.set(id, request);
    return request;
  }, []);

  const openSource = useCallback(async (fileId: string, line: number, end?: number) => {
    if (!snapshot.current) return;
    const request = ++sourceRequest.current;
    setSource({ state: 'loading', fileId, line });
    try {
      const data = await atlas.source(snapshot.current, fileId, line, end);
      if (request === sourceRequest.current) setSource({ state: 'ready', fileId, data, end });
    } catch (error) {
      if (request === sourceRequest.current) setSource({ state: 'error', fileId, line, message: errorMessage(error) });
    }
  }, []);

  const closeSource = useCallback(() => {
    sourceRequest.current++;
    setSource(undefined);
  }, []);

  return { status, currentStatus, overview, revision, detail: loaded.current, detailError, source, loadModule, loadFile, openSource, closeSource };
}
