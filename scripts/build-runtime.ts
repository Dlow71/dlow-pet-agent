import { build } from 'esbuild';
import { mkdir, copyFile, chmod } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { existsSync } from 'node:fs';

const root = resolve(import.meta.dir, '..');
const output = resolve(root, 'apps/desktop/src-tauri/resources');
await mkdir(output, { recursive: true });
await import('./prepare-browser');
await build({
  entryPoints: [resolve(root, 'packages/agent-adapter/src/server.ts')],
  outfile: resolve(output, 'runtime.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: false,
  minify: true,
  external: ['playwright-core'],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
const nodePath = execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim();
const nodeOutput = resolve(output, process.platform === 'win32' ? 'node.exe' : 'node');
await copyFile(nodePath, nodeOutput);
await chmod(nodeOutput, 0o755);
const licenses = resolve(output, 'licenses');
await mkdir(licenses, { recursive: true });
const nodeLicense = [
  resolve(dirname(nodePath), '../LICENSE'),
  resolve(dirname(nodePath), 'LICENSE'),
].find(existsSync);
if (!nodeLicense)
  throw new Error('The Node distribution LICENSE must be included in the runtime package.');
await copyFile(nodeLicense, resolve(licenses, 'Node-LICENSE.txt'));
await copyFile(
  resolve(root, 'THIRD_PARTY_NOTICES.md'),
  resolve(licenses, 'THIRD_PARTY_NOTICES.md'),
);
await copyFile(
  resolve(root, 'assets/licenses/Pi-LICENSE.txt'),
  resolve(licenses, 'Pi-LICENSE.txt'),
);
console.log(`Bundled Pi runtime and Node (${process.platform}/${process.arch}).`);
