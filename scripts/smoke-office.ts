import { build } from 'esbuild';
import { resolve } from 'node:path';

const outfile = resolve('apps/desktop/electron-dist/tests/office-smoke.mjs');
await build({
  entryPoints: ['tests-electron/office-smoke.ts'],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['playwright-core', 'electron-updater', 'electron', 'koffi'],
  banner: {
    js: "import {createRequire as makeRequire} from 'node:module';const require=makeRequire(import.meta.url);",
  },
});
const child = Bun.spawn(['node', outfile, ...process.argv.slice(2)], {
  stdout: 'inherit',
  stderr: 'inherit',
});
process.exitCode = await child.exited;
