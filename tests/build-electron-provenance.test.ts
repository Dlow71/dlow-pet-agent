import { afterAll, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectReleaseProvenance } from '../scripts/build-electron';

const temporary: string[] = [];
afterAll(async () => {
  for (const path of temporary) await rm(path, { recursive: true, force: true });
});

const sourceSha = '1234567890abcdef1234567890abcdef12345678';
const calls: Array<{ file: string; args: string[]; cwd: string }> = [];
function commands(status = '') {
  return async (file: string, args: string[], cwd: string) => {
    calls.push({ file, args, cwd });
    if (file === 'git' && args.join(' ') === 'rev-parse HEAD') return sourceSha;
    if (file === 'git' && args.join(' ') === 'status --porcelain --untracked-files=normal') return status;
    if (file === 'node' && args.join(' ') === '--version') return 'v22.22.0';
    throw new Error(`Unexpected command: ${file} ${args.join(' ')}`);
  };
}

async function fixture(lock?: string) {
  const root = await mkdtemp(join(tmpdir(), 'waven-build-provenance-'));
  temporary.push(root);
  if (lock !== undefined) await writeFile(join(root, 'bun.lock'), lock);
  return root;
}

test('records clean release HEAD, exact root lock bytes and actual Bun version', async () => {
  const root = await fixture('hello');
  calls.length = 0;
  expect(await collectReleaseProvenance(root, true, commands())).toEqual({
    sourceSha,
    lockfileSha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    nodeVersion: 'v22.22.0',
    bunVersion: Bun.version,
    sourceClean: true,
  });
  expect(calls).toEqual([
    { file: 'git', args: ['rev-parse', 'HEAD'], cwd: root },
    { file: 'git', args: ['status', '--porcelain', '--untracked-files=normal'], cwd: root },
    { file: 'node', args: ['--version'], cwd: root },
  ]);
  await writeFile(join(root, 'bun.lock'), 'hello\n');
  expect((await collectReleaseProvenance(root, true, commands()))?.lockfileSha256)
    .not.toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
});

for (const status of [' M tracked.ts', 'M  staged.ts', '?? untracked.ts']) {
  test(`rejects dirty release source before reading the lock or running Node: ${status}`, async () => {
    const root = await fixture(); // Deliberately no lockfile: the Git failure must win.
    calls.length = 0;
    await expect(collectReleaseProvenance(root, true, commands(status)))
      .rejects.toThrow('clean Git source tree');
    expect(calls.map(call => call.file)).toEqual(['git', 'git']);
  });
}

test('preview/dev skips provenance even without Git, a lockfile or Node', async () => {
  expect(await collectReleaseProvenance('/nonexistent-waven-preview-source', false, async () => {
    throw new Error('Preview must not invoke provenance commands');
  })).toBeUndefined();
});

test('missing release lockfile fails instead of recording incomplete provenance', async () => {
  const root = await fixture();
  calls.length = 0;
  await expect(collectReleaseProvenance(root, true, commands())).rejects.toThrow('ENOENT');
  expect(calls.map(call => call.file)).toEqual(['git', 'git']);
});

test('Git and Node failures propagate instead of recording guessed provenance', async () => {
  const root = await fixture('hello');
  for (const unavailable of ['git', 'node']) {
    const run = commands();
    await expect(collectReleaseProvenance(root, true, async (file, args, cwd) => {
      if (file === unavailable) throw new Error(`${file} unavailable`);
      return run(file, args, cwd);
    })).rejects.toThrow(`${unavailable} unavailable`);
  }
});
