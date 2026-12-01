import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { resolve, dirname, basename, relative, isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
const root = resolve(import.meta.dir, '..'),
  output = resolve(root, 'apps/desktop/electron-dist/tests/native-smoke.mjs');
await build({
  entryPoints: [resolve(root, 'tests-electron/native-smoke.ts')],
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['playwright-core', 'koffi'],
});
const args = process.argv.slice(2);
const packaged = args.indexOf('--packaged');
let isolated: string | undefined;
try {
  if (packaged >= 0) {
    if (!args[packaged + 1]) throw new Error('Supply the packaged executable path');
    const executable = resolve(args[packaged + 1]);
    const rel = relative(root, executable);
    if (rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel)) {
      // A package tested under the repository can silently resolve dependencies
      // from the developer's node_modules. Run a complete copy outside it.
      isolated = await mkdtemp(join(tmpdir(), 'dlow-electron-portable-'));
      const source =
        process.platform === 'darwin' ? resolve(executable, '../../..') : dirname(executable);
      const destination = join(isolated, basename(source));
      await cp(source, destination, {
        recursive: true,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
      });
      args[packaged + 1] = join(destination, relative(source, executable));
    }
  }
  const child = spawn('node', [output, ...args], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  });
  process.exitCode = await new Promise<number>((resolve) => {
    child.on('error', () => resolve(1));
    child.on('exit', (code) => resolve(code ?? 1));
  });
} finally {
  if (isolated)
    await rm(isolated, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
