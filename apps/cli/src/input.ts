import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import ignore from 'ignore';
import { codeExtension, pathOrder } from '../../../packages/graph-schema/src/index.ts';
import type { Diagnostic, Repository } from '../../../packages/graph-schema/src/index.ts';
import { AtlasError, errorInfo } from './errors.ts';
import { cacheRoot, hash, inside } from './storage.ts';

export type Entry = { path: string; oid?: string };
export type Input = {
  repository: Repository;
  identity: string;
  fingerprint: string;
  entries: Entry[];
  texts: Record<string, string>;
  diagnostics: Diagnostic[];
  gitRoot?: string;
  objectRoot?: string;
  source(path: string): Promise<string>;
};

const exec = promisify(execFile);
const children = new Set<AbortController>();
let stopping = false;
const shaPattern = /^[0-9a-f]{40}$/i;
const excluded = new Set(['.git', 'node_modules', 'bower_components', 'dist', 'build', 'coverage', 'out', '.next', '.nuxt', '.turbo', '.cache', '.output', '.yarn', 'vendor']);
const generated = /(?:\.min|\.bundle)\.[cm]?js(?:\.map)?$|\.tsbuildinfo$/i;
const maxIndexBytes = 8 * 1024 * 1024;

export function githubUrl(value: string) {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/?$/i.exec(value);
  if (!match) return undefined;
  const [, owner, slug] = match;
  const repo = slug.replace(/\.git$/i, '');
  if (![owner, repo].every(part => part && part !== '.' && part !== '..')) return undefined;
  return 'https://github.com/' + owner.toLowerCase() + '/' + repo.toLowerCase();
}

function localGithub(value: string) {
  return githubUrl(value.trim().replace(/^(?:git@github\.com:|ssh:\/\/git@github\.com\/)/i, 'https://github.com/'));
}

export function isRemoteRef(ref: string) {
  if (shaPattern.test(ref)) return true;
  if (!/^refs\/(?:heads|tags)\//.test(ref)) return false;
  if (/[\x00-\x20\x7f~^:?*\[\\]/.test(ref) || ref.includes('..') || ref.includes('@{') || ref.endsWith('.')) return false;
  return ref.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

function gitEnvironment(isolated: boolean) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  return {
    ...env, GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0',
    ...(isolated && { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null' }),
  };
}

export async function git(root: string, args: string[], isolated = false) {
  if (stopping) throw new Error('Git operations were stopped');
  const controller = new AbortController();
  children.add(controller);
  try {
    const { stdout } = await exec('git', ['-C', root, ...args], {
      env: gitEnvironment(isolated), encoding: 'buffer', maxBuffer: 128 * 1024 * 1024,
      signal: controller.signal,
    });
    return stdout;
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString().trim();
    if (stderr) throw new Error(stderr.replaceAll(root + sep, '').replaceAll(root, '.'));
    throw error;
  } finally {
    children.delete(controller);
  }
}

export function stopGit() {
  stopping = true;
  for (const child of children) child.abort();
}

export async function verify(root: string, sha: string, isolated = false) {
  await git(root, ['cat-file', '-e', sha + '^{tree}'], isolated);
  return sha;
}

export async function resolveCommit(root: string, ref: string, isolated = false) {
  return (await git(root, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'], isolated)).toString().trim();
}

export class RefFailure extends AtlasError {
  readonly stage: 'resolve' | 'fetch' | 'verify';
  readonly sha?: string;
  constructor(stage: RefFailure['stage'], code: string, message: string, sha?: string) {
    super(code, message);
    this.stage = stage;
    this.sha = sha;
  }
}

export async function getCommit(root: string, ref: string, remote?: string) {
  let sha: string;
  if (remote) {
    if (shaPattern.test(ref)) {
      ref = ref.toLowerCase();
      const cached = await resolveCommit(root, ref, true).catch(() => undefined);
      if (cached && await verify(root, cached, true).catch(() => undefined)) return cached;
    }
    const destination = 'refs/atlas/' + randomUUID();
    try {
      try {
        await git(root, [
          '-c', 'credential.helper=', '-c', 'http.followRedirects=false',
          '-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=45',
          '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always',
          'fetch', '--depth=1', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance',
          '--', remote, ref + ':' + destination,
        ], true);
      } catch (error) {
        throw new RefFailure('fetch', 'REF_FETCH_FAILED', errorInfo(error).message);
      }
      try {
        sha = await resolveCommit(root, destination, true);
      } catch (error) {
        throw new RefFailure('verify', 'REF_VERIFY_FAILED', errorInfo(error).message, shaPattern.test(ref) ? ref.toLowerCase() : undefined);
      }
    } finally {
      await git(root, ['update-ref', '-d', destination], true).catch(() => undefined);
    }
  } else {
    try {
      sha = await resolveCommit(root, ref);
    } catch (error) {
      throw new RefFailure('resolve', 'REF_RESOLVE_FAILED', errorInfo(error).message);
    }
  }
  try {
    return await verify(root, sha, Boolean(remote));
  } catch (error) {
    throw new RefFailure('verify', 'REF_VERIFY_FAILED', errorInfo(error).message, sha);
  }
}

export function eligible(path: string) {
  return !path.split('/').some(part => !part || part === '.' || part === '..' || excluded.has(part.toLowerCase()))
    && !generated.test(path);
}

function indexable(path: string) {
  return codeExtension.test(path) || /(?:^|\/)[^/]+\.json$/i.test(path) || /(?:^|\/)pnpm-workspace\.yaml$/.test(path);
}

function nul(data: Buffer) {
  return data.toString('utf8').split('\0').slice(0, -1);
}

export function inScope(path: string, scope: string) {
  return scope === '.' || path.startsWith(scope + '/');
}

export async function treeEntries(root: string, sha: string, isolated = false) {
  const records = nul(await git(root, ['ls-tree', '-r', '-z', '--full-tree', sha], isolated));
  return records.flatMap(record => {
    const tab = record.indexOf('\t');
    const [mode, kind, oid] = record.slice(0, tab).split(' ');
    const path = record.slice(tab + 1);
    return kind === 'blob' && /^100/.test(mode) && eligible(path) ? [{ path, oid }] : [];
  });
}

async function readBlobs(root: string, oids: string[], isolated: boolean) {
  if (!oids.length) return new Map<string, Buffer>();
  if (stopping) throw new Error('Git operations were stopped');
  const controller = new AbortController();
  children.add(controller);
  try {
    const chunks = await new Promise<Buffer[]>((accept, reject) => {
      const child = spawn('git', ['-C', root, 'cat-file', '--batch'], { env: gitEnvironment(isolated), signal: controller.signal });
      const data: Buffer[] = [];
      child.stdout.on('data', chunk => data.push(chunk));
      child.stderr.resume();
      child.stdin.on('error', reject);
      child.on('error', reject);
      child.on('close', code => code === 0 ? accept(data) : reject(new Error('Git could not read indexed blobs')));
      child.stdin.end(oids.join('\n') + '\n');
    });
    const result = new Map<string, Buffer>();
    const data = Buffer.concat(chunks);
    let position = 0;
    for (const oid of oids) {
      const end = data.indexOf(10, position);
      const [found, type, length] = data.subarray(position, end).toString().split(' ');
      const size = Number(length);
      if (found !== oid || type !== 'blob' || !Number.isSafeInteger(size) || end + 1 + size >= data.length) {
        throw new Error('Incomplete Git blob ' + oid);
      }
      if (size <= maxIndexBytes) result.set(oid, data.subarray(end + 1, end + 1 + size));
      position = end + size + 2;
    }
    return result;
  } finally {
    children.delete(controller);
  }
}

function toPosix(path: string) {
  return path.split(sep).join('/');
}

async function optionalText(path: string) {
  if (!await lstat(path).then(stat => stat.isFile(), () => false)) return undefined;
  return readWorkFile(dirname(path), basename(path)).then(bytes => bytes.toString(), () => undefined);
}

async function scanPlain(root: string) {
  const found: string[] = [];
  async function walk(path: string, parents: { prefix: string; rules: ReturnType<typeof ignore> }[]) {
    const location = join(root, path);
    const contents = await optionalText(join(location, '.gitignore'));
    const rules = contents ? [...parents, { prefix: path, rules: ignore().add(contents) }] : parents;
    for (const entry of await readdir(location, { withFileTypes: true })) {
      const name = path ? path + '/' + entry.name : entry.name;
      if (!eligible(name) || entry.isSymbolicLink()) continue;
      let ignored = false;
      for (const { prefix, rules: matcher } of rules) {
        const local = (prefix ? name.slice(prefix.length + 1) : name) + (entry.isDirectory() ? '/' : '');
        const result = matcher.test(local);
        if (result.ignored || result.unignored) ignored = result.ignored;
      }
      if (ignored) continue;
      if (entry.isDirectory()) {
        if (!await lstat(join(root, name, '.git')).catch(() => undefined)) await walk(name, rules);
      } else if (entry.isFile()) found.push(name);
    }
  }
  await walk('', []);
  return found;
}

async function readWorkFile(root: string, path: string) {
  const candidate = resolve(root, path);
  if (!inside(root, candidate) || candidate !== await realpath(candidate)) throw new Error('Source path changed');
  const file = await open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxIndexBytes) throw new Error('File is unsupported or exceeds 8 MiB');
    return await file.readFile();
  } finally {
    await file.close();
  }
}

export async function collect<T, U>(items: T[], fn: (item: T) => Promise<U>, batchSize = 24) {
  const results: U[] = [];
  for (let start = 0; start < items.length; start += batchSize) {
    results.push(...await Promise.all(items.slice(start, start + batchSize).map(fn)));
  }
  return results;
}

export async function prepareInput(value: string, ref?: string, progress?: (stage: 'fetch' | 'resolve' | 'scan') => void): Promise<Input> {
  const remote = githubUrl(value);
  let gitRoot: string | undefined;
  let root: string;
  let scope: string;
  let github: string | undefined;
  if (remote) {
    github = remote;
    root = join(cacheRoot, 'objects', hash(remote));
    await mkdir(root, { recursive: true, mode: 0o700 });
    // Initialization can be repeated against an existing bare repository.
    await git(root, ['init', '--bare', '--quiet', '--template='], true);
    gitRoot = root;
    scope = '.';
  } else {
    if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) throw new AtlasError('INVALID_INPUT', 'Expected a local directory or https://github.com/owner/repo');
    root = await realpath(resolve(value)).catch(() => { throw new AtlasError('INPUT_NOT_FOUND', 'Directory does not exist: ' + value); });
    if (!(await lstat(root)).isDirectory()) throw new AtlasError('INPUT_NOT_DIRECTORY', 'Expected a directory: ' + value);
    const reported = await git(root, ['rev-parse', '--show-toplevel']).catch(() => undefined);
    gitRoot = reported ? await realpath(reported.toString().replace(/\r?\n$/, '')) : undefined;
    scope = gitRoot ? toPosix(relative(gitRoot, root)) || '.' : '.';
    if (gitRoot) {
      const origin = await git(gitRoot, ['remote', 'get-url', 'origin']).catch(() => undefined);
      if (origin) github = localGithub(origin.toString());
    }
  }

  const identity = remote || gitRoot || root;
  const commit = remote || ref;
  if (commit && !gitRoot) throw new AtlasError('GIT_REQUIRED', 'A Git repository is required to read a ref');
  if (commit) progress?.(remote ? 'fetch' : 'resolve');
  const headSha = commit ? await getCommit(gitRoot!, ref ?? 'HEAD', remote) : undefined;
  progress?.('scan');
  const diagnostics: Diagnostic[] = [];
  const texts: Record<string, string> = Object.create(null);
  const fingerprints = new Map<string, string>();
  let entries: Entry[];
  let read: (path: string) => Promise<string>;
  if (headSha) {
    entries = (await treeEntries(gitRoot!, headSha, Boolean(remote))).filter(entry => inScope(entry.path, scope));
    const candidates = entries.filter(entry => indexable(entry.path));
    const oids = [...new Set(candidates.map(entry => entry.oid!))];
    for (let i = 0; i < oids.length; i += 64) {
      const contents = await readBlobs(gitRoot!, oids.slice(i, i + 64), Boolean(remote));
      for (const [oid, bytes] of contents) if (!bytes.includes(0)) fingerprints.set(oid, bytes.toString('utf8'));
    }
    for (const { path, oid } of candidates) {
      const text = fingerprints.get(oid!);
      if (text !== undefined) texts[path] = text;
      else diagnostics.push(skipDiagnostic(path));
    }
    read = async path => {
      if (!(path in texts)) throw new AtlasError('UNKNOWN_SOURCE', 'Source is not indexed', 404);
      return texts[path];
    };
  } else {
    const prefix = scope === '.' ? '' : scope + '/';
    const listing = gitRoot
      ? nul(await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.']))
      : await scanPlain(root);
    const paths = [...new Set(listing)].filter(eligible).sort(pathOrder);
    entries = (await collect(paths, async path => {
      const file = join(root, path);
      if (!(await lstat(file).catch(() => undefined))?.isFile()) return undefined;
      if (!indexable(path)) return { path: prefix + path };
      try {
        const bytes = await readWorkFile(root, path);
        if (bytes.includes(0)) throw new Error('Binary file');
        texts[prefix + path] = bytes.toString('utf8');
        fingerprints.set(prefix + path, hash(bytes));
        return { path: prefix + path };
      } catch {
        diagnostics.push(skipDiagnostic(prefix + path));
        return undefined;
      }
    })).filter((entry): entry is Entry => Boolean(entry));
    read = async path => {
      const expected = fingerprints.get(path);
      if (!expected) throw new AtlasError('UNKNOWN_SOURCE', 'Source is not indexed', 404);
      const bytes = await readWorkFile(root, path.slice(prefix.length)).catch(() => undefined);
      if (!bytes || hash(bytes) !== expected) throw new AtlasError('SOURCE_CHANGED', '工作区文件已变动，请重新索引。', 409);
      return bytes.toString('utf8');
    };
  }

  const name = remote ? remote.slice('https://github.com/'.length) : basename(gitRoot || root) || root;
  return {
    repository: { name, mode: remote ? 'github' : commit ? 'commit' : 'workspace', scope, headSha, github },
    identity,
    fingerprint: headSha ?? hash(JSON.stringify([...fingerprints].sort(([a], [b]) => pathOrder(a, b)))),
    entries, texts, diagnostics: diagnostics.sort((a, b) => pathOrder(a.message, b.message)),
    gitRoot, objectRoot: remote ? gitRoot : undefined,
    source: read,
  };
}

function skipDiagnostic(path: string): Diagnostic {
  return { severity: 'warning', code: 'SKIPPED_SOURCE', message: 'Skipped unreadable, oversized or binary input: ' + path };
}
