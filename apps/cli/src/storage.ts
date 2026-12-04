import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

export const cacheRoot = process.env.CODEBASE_ATLAS_CACHE || join(tmpdir(), 'codebase-atlas-' + (process.getuid?.() ?? 'local'));

export function hash(...values: (string | Buffer)[]) {
  const result = createHash('sha256');
  for (const value of values) {
    const bytes = typeof value === 'string' ? Buffer.from(value) : value;
    result.update(String(bytes.length)).update(':').update(bytes);
  }
  return result.digest('hex');
}

export function inside(root: string, file: string) {
  const name = relative(root, file);
  return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
}

export async function readCache<T>(group: string, key: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(join(cacheRoot, group, key + '.json'), 'utf8')) as T;
  } catch {
    return undefined;
  }
}

const pending = new Set<string>();

export async function writeCache(group: string, key: string, value: unknown) {
  const directory = join(cacheRoot, group);
  const temporary = join(directory, '.' + randomUUID() + '.tmp');
  pending.add(temporary);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, join(directory, key + '.json'));
  } finally {
    await rm(temporary, { force: true });
    pending.delete(temporary);
  }
}

export async function removeTemporaryFiles() {
  await Promise.all([...pending].map(file => rm(file, { force: true })));
}
