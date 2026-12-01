import { build } from 'esbuild';
import { mkdir, writeFile, cp } from 'node:fs/promises';
import { resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
const root = resolve(import.meta.dir, '..'),
  desktop = resolve(root, 'apps/desktop'),
  out = resolve(desktop, 'electron-dist');
await mkdir(out, { recursive: true });
await build({
  entryPoints: [resolve(desktop, 'electron/terminal-service.ts')],
  outfile: resolve(desktop, 'resources/terminal-service.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['node-pty', 'koffi'],
});
const ptySource = await realpath(resolve(desktop, 'node_modules/node-pty'));
await cp(ptySource, resolve(desktop, 'resources/node_modules/node-pty'), {
  recursive: true,
  filter: (path) => !path.endsWith('.pdb') && !path.includes('/src/') && !path.includes('\\src\\'),
});
await build({
  entryPoints: [resolve(desktop, 'electron/main.ts')],
  outfile: resolve(out, 'main.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['electron', 'node-pty', '@napi-rs/keyring', 'electron-updater', 'koffi'],
  banner: {
    js: "import { createRequire as __bundleCreateRequire } from 'node:module'; const require = __bundleCreateRequire(import.meta.url);",
  },
});
await build({
  entryPoints: [resolve(desktop, 'electron/preload.ts')],
  outfile: resolve(out, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
});
await writeFile(
  resolve(out, 'build-info.json'),
  JSON.stringify({
    version: (await Bun.file(resolve(desktop, 'package.json')).json()).version,
    preview: process.env.DLOW_ELECTRON_RELEASE !== '1',
    updates: false,
  }),
);
await cp(resolve(root, 'assets/skills'), resolve(desktop, 'resources/skills'), { recursive: true });
await cp(resolve(desktop, 'src-tauri/icons/128x128.png'), resolve(desktop, 'resources/icon.png'));
console.log('Built Electron main process and sandboxed preload.');
