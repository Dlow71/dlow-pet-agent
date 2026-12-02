import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
const root = resolve(import.meta.dir, '..');
const output = resolve(root, 'apps/desktop/electron-dist/tests/host.test.mjs');
await build({
  entryPoints: [
    resolve(root, 'tests-electron/host.test.ts'),
    resolve(root, 'tests-electron/newapi-account.test.ts'),
    resolve(root, 'tests-electron/updates.test.ts'),
  ],
  outdir: resolve(root, 'apps/desktop/electron-dist/tests'),
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['electron', 'node-pty', '@napi-rs/keyring', 'electron-updater', 'koffi'],
  banner: {
    js: "import { createRequire as __bundleCreateRequire } from 'node:module'; const require = __bundleCreateRequire(import.meta.url);",
  },
});
const child = spawn(
  'node',
  ['--test', output, resolve(root, 'apps/desktop/electron-dist/tests/newapi-account.test.mjs'),
    resolve(root, 'apps/desktop/electron-dist/tests/updates.test.mjs')],
  { cwd: root, stdio: 'inherit', windowsHide: true },
);
const exit = await new Promise<number>((resolve) => {
  child.on('error', () => resolve(1));
  child.on('exit', (code) => resolve(code ?? 1));
});
if (exit) process.exit(exit);
