import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { resolve, dirname, basename, relative, isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { cp, mkdtemp, rm, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import {
  assertSmokeBuildInfo, clearedSmokeEnvironment, readSmokeBuildInfo, verifyEmbeddedManualUpdates,
} from '../tests-electron/smoke-updates';
const root = resolve(import.meta.dir, '..'),
  output = resolve(root, 'apps/desktop/electron-dist/tests/native-smoke.mjs');
const args = process.argv.slice(2);
const packaged = args.indexOf('--packaged');
if (packaged >= 0 && (!args[packaged + 1] || args[packaged + 1].startsWith('--')))
  throw new Error('Supply the packaged executable path');
const executable = packaged >= 0 ? resolve(args[packaged + 1]) : undefined;
const info = readSmokeBuildInfo(resolve(root, 'apps/desktop'), executable);
const { version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
assertSmokeBuildInfo(info, version);
// Check actual embedded bytes with no environment override and no network. This
// evidence is protocol-only; native IPC below uses an isolated loopback feed.
if (!info.preview && process.platform === 'darwin') {
  const evidence = await verifyEmbeddedManualUpdates(info, clearedSmokeEnvironment(process.env, 'unused-protocol-profile'));
  console.log(JSON.stringify({ passed: true, ...evidence, packaged: packaged >= 0, version: info.version }));
}
if (args.includes('--updates-only')) {
  if (info.preview || process.platform !== 'darwin') throw new Error('--updates-only requires a formal Mac manual-download build');
} else {
  await build({
    entryPoints: [resolve(root, 'tests-electron/native-smoke.ts')],
    outfile: output,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['playwright-core', 'koffi', 'electron-updater'],
  });
  let isolated: string | undefined;
  try {
    if (executable) {
      const rel = relative(root, executable);
      if (rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel)) {
        // A package tested under the repository can silently resolve dependencies
        // from the developer's node_modules. Run a complete copy outside it.
        isolated = await mkdtemp(join(tmpdir(), 'dlow-electron-portable-'));
        const source = process.platform === 'darwin' ? resolve(executable, '../../..') : dirname(executable);
        const destination = join(isolated, basename(source));
        await cp(source, destination, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
        args[packaged + 1] = join(destination, relative(source, executable));
      }
    }
    const child = spawn('node', [output, ...args], { cwd: root, stdio: 'inherit', windowsHide: true });
    process.exitCode = await new Promise<number>((resolve) => {
      child.on('error', () => resolve(1));
      child.on('exit', (code) => resolve(code ?? 1));
    });
  } finally {
    if (isolated) await rm(isolated, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
