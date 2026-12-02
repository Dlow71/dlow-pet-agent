import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, join, basename, relative } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(import.meta.dir, '..');
const output = join(root, 'apps/desktop/electron-dist/tests/platform-onboarding.mjs');
await build({
  entryPoints: [join(root, 'tests-electron/platform-onboarding.ts')],
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['playwright-core', 'esbuild'],
});
const args = process.argv.slice(2);
const index = args.indexOf('--packaged');
let copied: string | undefined;
try {
  if (index >= 0) {
    if (!args[index + 1]) throw Error('Supply the packaged executable path');
    const executable = resolve(args[index + 1]);
    const source =
      process.platform === 'darwin' ? resolve(executable, '../../..') : resolve(executable, '..');
    copied = await mkdtemp(join(tmpdir(), 'dlow-platform-package-'));
    const destination = join(copied, basename(source));
    await cp(source, destination, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    args[index + 1] = join(destination, relative(source, executable));
  }
  const child = spawn('node', [output, ...args], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  });
  process.exitCode = await new Promise<number>((resolve) => {
    child.once('error', () => resolve(1));
    child.once('exit', (code) => resolve(code ?? 1));
  });
} finally {
  if (copied) await rm(copied, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
