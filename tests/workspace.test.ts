import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readWorkspaceFile,
  saveWorkspaceFile,
  workspacePath,
} from '../packages/agent-adapter/src/workspace';

const roots: string[] = [];
afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});

test('workspace file tools reject traversal, symlink escapes and Git metadata, including new paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dlow-workspace-'));
  const outside = await mkdtemp(join(tmpdir(), 'dlow-outside-'));
  roots.push(root, outside);
  await mkdir(join(root, '.git'));
  await symlink(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  await symlink(join(root, '.git'), join(root, 'git-alias'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(outside, 'private.txt'), 'outside');
  for (const path of [
    '../private.txt',
    join(outside, 'private.txt'),
    'escape/private.txt',
    'escape/not-yet/new.txt',
    '.git/config',
    'git-alias/config',
  ]) {
    await expect(workspacePath(root, path)).rejects.toThrow();
  }
  expect(await workspacePath(root, 'new/deep/file.ts')).toContain(join('new', 'deep', 'file.ts'));
  expect(await readFile(join(outside, 'private.txt'), 'utf8')).toBe('outside');
});

test('manual source saves detect an external edit and preserve both the disk file and unsaved input', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dlow-revision-'));
  roots.push(root);
  await writeFile(join(root, 'code.ts'), 'before\n');
  const original = await readWorkspaceFile(root, 'code.ts');
  await writeFile(join(root, 'code.ts'), 'external\n');
  await expect(
    saveWorkspaceFile(root, 'code.ts', 'my change\n', original.revision),
  ).rejects.toThrow('File changed on disk');
  expect(await readFile(join(root, 'code.ts'), 'utf8')).toBe('external\n');
  const latest = await readWorkspaceFile(root, 'code.ts');
  expect((await saveWorkspaceFile(root, 'code.ts', 'merged\n', latest.revision)).text).toBe(
    'merged\n',
  );
});
