import { build } from 'esbuild';
import { mkdir, writeFile, cp, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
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
const ptyOutput = resolve(desktop, 'resources/node_modules/node-pty');
await cp(ptySource, ptyOutput, {
  recursive: true,
  filter: (path) => {
    const parts = relative(ptySource, path).split(sep);
    return !/\.(pdb|map)$/i.test(path) && !parts.includes('src') &&
      !(parts[0] === 'prebuilds' && parts[1] && parts[1] !== `${process.platform}-${process.arch}`);
  },
});
// The npm prebuild archive can contain a non-executable macOS spawn helper.
// Repair the bundled copy so both development and installed PTYs can launch.
if (process.platform !== 'win32') {
  for (const directory of [
    'build/Release',
    'build/Debug',
    `prebuilds/${process.platform}-${process.arch}`,
  ]) {
    const helper = resolve(ptyOutput, directory, 'spawn-helper');
    if (existsSync(helper)) await chmod(helper, 0o755);
  }
}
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
