import type { Changes, Comparison, Diagnostic, FileChange, FullGraph, LineRange } from '../../../packages/graph-schema/src/index.ts';
import { errorInfo } from './errors.ts';
import { collect, getCommit, git, inScope, RefFailure, treeEntries } from './input.ts';
import type { Input } from './input.ts';
import { hash, readCache, writeCache } from './storage.ts';

const diffVersion = '1';
const diffFlags = ['--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=none', '--diff-algorithm=myers', '--no-indent-heuristic'];

type RunComparison = { comparison: Comparison; changes?: Changes; diagnostic?: Diagnostic };

export async function compare(input: Input, requestedBase?: string): Promise<RunComparison> {
  if (requestedBase === undefined) return { comparison: { status: 'not-requested' } };
  const root = input.gitRoot!;
  const remote = input.objectRoot ? input.repository.github : undefined;
  const headSha = input.repository.headSha!;
  let baseSha: string | undefined;
  try {
    baseSha = await getCommit(root, requestedBase, remote);
    const key = hash(input.identity, input.repository.scope, headSha, baseSha, diffVersion);
    let changes = await readCache<Changes>('changes', key);
    if (!changes) {
      changes = await diffTrees(root, input.repository.scope, baseSha, headSha, Boolean(remote), input.entries);
      await writeCache('changes', key, changes).catch(() => undefined);
    }
    return { comparison: { status: 'ready', requestedBase, baseSha, changedFileCount: Object.keys(changes.files).length }, changes };
  } catch (error) {
    const info = errorInfo(error, 'DIFF_FAILED');
    const failureStage = error instanceof RefFailure ? error.stage : 'diff';
    return {
      comparison: { status: 'unavailable', requestedBase, baseSha: baseSha ?? (error instanceof RefFailure ? error.sha : undefined), failureStage, errorCode: info.code },
      diagnostic: { code: info.code, message: info.message, severity: 'warning' },
    };
  }
}

export async function diffTrees(root: string, scope: string, baseSha: string, headSha: string, isolated = false, knownHead?: Input['entries']): Promise<Changes> {
  const files: Changes['files'] = Object.create(null);
  if (baseSha === headSha) return { baseSha, headSha, files };
  const [raw, numbers, oldTree, newTree] = await Promise.all([
    git(root, ['diff', ...diffFlags, '-M', '--name-status', '-z', baseSha, headSha, '--'], isolated),
    git(root, ['diff', ...diffFlags, '-M', '--numstat', '-z', baseSha, headSha, '--'], isolated),
    treeEntries(root, baseSha, isolated),
    knownHead ?? treeEntries(root, headSha, isolated),
  ]);
  const before = new Map(oldTree.map(entry => [entry.path, entry.oid!]));
  const after = new Map(newTree.map(entry => [entry.path, entry.oid!]));
  const numstat = new Map<string, { added: number; deleted: number; binary: boolean }>();
  const counts = numbers.toString().split('\0');
  for (let i = 0; i < counts.length - 1; i++) {
    const columns = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(counts[i]);
    if (!columns) throw new Error('Invalid Git numstat output');
    const [, additions, deletions, path] = columns;
    let name = path;
    if (!name) {
      name = counts[i + 2];
      i += 2;
    }
    numstat.set(name, { added: Number(additions) || 0, deleted: Number(deletions) || 0, binary: additions === '-' });
  }

  const status = raw.toString().split('\0');
  const records: { kind: string; path: string; oldPath: string }[] = [];
  for (let i = 0; i < status.length - 1;) {
    const kind = status[i++][0];
    const oldPath = status[i++];
    const path = kind === 'R' ? status[i++] : oldPath;
    records.push({ kind, path, oldPath });
  }

  await collect(records, async ({ kind, path, oldPath }) => {
    const oldBlob = inScope(oldPath, scope) ? before.get(oldPath) : undefined;
    const newBlob = inScope(path, scope) ? after.get(path) : undefined;
    if (!oldBlob && !newBlob) return;
    let stats = numstat.get(path);
    if (!stats) throw new Error('Missing Git statistics for ' + path);
    const currentRanges: LineRange[] = [];
    if (!oldBlob || !newBlob) {
      if (kind !== 'A' && kind !== 'D') {
        const bytes = await git(root, ['cat-file', 'blob', (newBlob ?? oldBlob)!], isolated);
        const binary = bytes.subarray(0, 8000).includes(0);
        const lines = binary || !bytes.length ? 0 : bytes.reduce((count, byte) => count + Number(byte === 10), Number(bytes.at(-1) !== 10));
        stats = { binary, added: newBlob ? lines : 0, deleted: oldBlob ? lines : 0 };
      }
      if (newBlob && stats.added) currentRanges.push({ startLine: 1, endLine: stats.added });
    } else if (oldBlob !== newBlob && stats.added && !stats.binary) {
      const patch = await git(root, ['diff', ...diffFlags, '--unified=0', oldBlob, newBlob], isolated);
      for (const match of patch.toString().matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
        const startLine = Number(match[1]);
        const count = Number(match[2] ?? 1);
        if (count > 0) currentRanges.push({ startLine, endLine: startLine + count - 1 });
      }
    }
    const name = newBlob ? path : oldPath;
    const fileStatus = !oldBlob ? 'added' : !newBlob ? 'deleted' : kind === 'R' ? 'renamed' : kind === 'T' ? 'type-changed' : 'modified';
    files[name] = { path: name, status: fileStatus, ...(fileStatus === 'renamed' && { previousPath: oldPath }), ...stats, currentRanges, symbolIds: [] };
  });
  return { baseSha, headSha, files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) };
}

export function markSymbols(graph: FullGraph, changes: Changes) {
  const paths = new Map(graph.files.map(file => [file.id, file.path]));
  for (const symbol of graph.symbols) {
    const file = changes.files[paths.get(symbol.fileId)!];
    if (!file) continue;
    const { startLine, endLine, endColumn } = symbol.declaration;
    const lastLine = endColumn === 1 && startLine !== endLine ? endLine - 1 : endLine;
    if (file.currentRanges.some(range => startLine <= range.endLine && range.startLine <= lastLine)) file.symbolIds.push(symbol.id);
  }
}
