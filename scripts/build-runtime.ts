import { build } from 'esbuild';
import { mkdir, copyFile, chmod, writeFile, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { existsSync } from 'node:fs';

const root = resolve(import.meta.dir, '..');
const output = resolve(root, 'apps/desktop/resources');
await mkdir(output, { recursive: true });
await import('./prepare-browser');
await import('./prepare-code-tools');
await import('./prepare-runtime-dependencies');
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
await build({
  entryPoints: [resolve(root, 'packages/agent-adapter/src/server.ts')],
  outfile: resolve(output, 'runtime.mjs'),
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
  plugins: [
    {
      // M0 only relocates existing legacy imports. M1 replaces them with SDK exports.
      name: 'external-pi-legacy-paths',
      setup(builder) {
        builder.onResolve({ filter: /node_modules\/@earendil-works\// }, (args) => ({
          path: `./node_modules/${args.path.split('node_modules/').at(-1)}`,
          external: true,
        }));
      },
    },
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
      browser: JSON.parse(await readFile(resolve(output, 'browser-runtime.json'), 'utf8')),
    },
    null,
    2,
  ),
);
console.log(`Bundled Pi runtime and Node (${process.platform}/${process.arch}).`);
