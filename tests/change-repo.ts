import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '../apps/cli/src/input.ts';
import { fixtures, temp } from './helpers.ts';

export async function changeRepo(t: Parameters<typeof temp>[0]) {
  const directory = await temp(t, 'atlas git 测试 ');
  await git(directory, ['init', '-q', '-b', 'main']);
  await git(directory, ['config', 'user.email', 'atlas-fixture@example.invalid']);
  await git(directory, ['config', 'user.name', 'Atlas Fixture']);
  await git(directory, ['config', 'commit.gpgsign', 'false']);
  await git(directory, ['config', 'tag.gpgSign', 'false']);
  await git(directory, ['config', 'core.hooksPath', '/dev/null']);
  await cp(join(fixtures, 'changes/baseline/src'), join(directory, 'src'), { recursive: true });
  await mkdir(join(directory, 'outside'));
  await mkdir(join(directory, 'unchanged'));
  await writeFile(join(directory, 'unchanged/index.ts'), 'export const quiet = true;');
  const across = Array.from({ length: 20 }, (_, i) => '// moved source ' + i).join('\n') + '\n';
  await writeFile(join(directory, 'outside/across.ts'), across);
  await writeFile(join(directory, 'src/image.dat'), Buffer.from([1, 0, 255]));
  await git(directory, ['add', '.']);
  await git(directory, ['commit', '-qm', 'base']);
  const base = (await git(directory, ['rev-parse', 'HEAD'])).toString().trim();
  await git(directory, ['tag', '-a', 'baseline-tag', '-m', 'test tag']);
  await rm(join(directory, 'src'), { recursive: true });
  await cp(join(fixtures, 'changes/target/src'), join(directory, 'src'), { recursive: true });
  await writeFile(join(directory, 'src/across.ts'), across);
  await rm(join(directory, 'outside/across.ts'));
  await writeFile(join(directory, 'src/image.dat'), Buffer.from([2, 0, 255]));
  await git(directory, ['add', '-A']);
  await git(directory, ['commit', '-qm', 'head']);
  const head = (await git(directory, ['rev-parse', 'HEAD'])).toString().trim();
  return { directory, base, head };
}
