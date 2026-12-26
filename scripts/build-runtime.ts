import { buildPaths } from './build-storage';
import { build } from 'esbuild';
import { mkdir, copyFile, chmod, writeFile, readFile, readdir, unlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { existsSync } from 'node:fs';

const root = resolve(import.meta.dir, '..');
const output = buildPaths(root).resources;
await mkdir(output, { recursive: true });
await import('./prepare-marketplace');
await writeFile(resolve(output, 'pi-host-sdk.mjs'), "export { ProjectTrustStore } from '@earendil-works/pi-coding-agent';\n");
const lite = process.env.WAVEN_LITE === '1';
if (!lite) await import('./prepare-browser');
await import('./prepare-code-tools');
await import('./prepare-runtime-dependencies');
// The bundled XLSX module resolves the non-rendering core relative to its
// own runtime chunk. Keep the UI, fonts and full graphics core out of Pi.
const sheetCore = 'xlsx_wasm_lean_bg.wasm';
await mkdir(resolve(output, 'generated'), { recursive: true });
await copyFile(
  resolve(root, 'packages/capabilities/node_modules/@betteroffice/xlsx/dist/generated', sheetCore),
  resolve(output, 'generated', sheetCore),
);
if (process.platform === 'darwin' || process.platform === 'win32') {
  await build({
    entryPoints: [resolve(root, process.platform === 'win32'
      ? 'packages/capabilities/src/windows-computer-service.ts'
      : 'packages/capabilities/src/codex-service.ts')],
    outfile: resolve(output, 'codex-computer-service.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  if (process.platform === 'darwin') {
    const adapterRoot = resolve(root, 'packages/capabilities/node_modules/codex-computer-use-mcp');
    await mkdir(resolve(output, 'licenses'), { recursive: true });
    await copyFile(resolve(adapterRoot, 'LICENSE'), resolve(output, 'licenses/Codex-Computer-Use-MCP-LICENSE.txt'));
  }
}
// Remove only generated entry chunks; obsolete chunks must not ship in later releases.
for (const file of await readdir(output))
  if (/^runtime-[A-Z0-9]{8}\.mjs$/.test(file)) await unlink(resolve(output, file));
await build({
  entryPoints: { runtime: resolve(root, 'packages/agent-adapter/src/server.ts') },
  outdir: output,
  splitting: true,
  chunkNames: 'runtime-[hash]',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: false,
  minify: true,
  external: [
    'playwright-core', '@earendil-works/pi-coding-agent', '@earendil-works/pi-agent-core',
    '@earendil-works/pi-ai', '@earendil-works/pi-ai/*', '@earendil-works/pi-tui',
    'typebox', 'typebox/*', 'jiti',
  ],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
const nodePath = execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim();
const nodeVersion = execFileSync(nodePath, ['-p', 'process.versions.node'], {
  encoding: 'utf8',
}).trim();
if (nodeVersion !== '22.22.0')
  throw new Error('Use the pinned Node 22.22.0 toolchain to build the self-contained application.');
const nodeOutput = resolve(output, process.platform === 'win32' ? 'node.exe' : 'node');
// Windows locks executables used by an open development instance. Reuse only an
// exact byte match; a different toolchain still has to be copied successfully.
const sameNode = existsSync(nodeOutput) &&
  (await readFile(nodePath)).equals(await readFile(nodeOutput));
if (!sameNode) await copyFile(nodePath, nodeOutput);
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
await import('./prepare-licenses');
await writeFile(
  resolve(output, 'runtime-info.json'),
  JSON.stringify(
    {
      node: nodeVersion,
      pi: '1.6.1',
      piCodingTools: '1.6.1',
      computerUse: { adapter: process.platform === 'win32' ? 'official-windows-sky' : 'codex-computer-use-mcp', version: process.platform === 'win32' ? 'installed' : '0.7.1', bundled: ['darwin', 'win32'].includes(process.platform), requires: 'User-installed official Codex/ChatGPT Computer Use runtime' },
      platform: process.platform,
      arch: process.arch,
      browser: lite ? { engine: 'electron' } : JSON.parse(await readFile(resolve(output, 'browser-runtime.json'), 'utf8')),
    },
    null,
    2,
  ),
);
console.log(`Bundled Pi runtime and Node (${process.platform}/${process.arch}).`);
