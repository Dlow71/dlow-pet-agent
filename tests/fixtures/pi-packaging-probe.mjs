import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  DefaultResourceLoader, SettingsManager, createEventBus, createFindTool, createGrepTool,
  createMcpExtension, createCodemodeExtension, createToolSearchExtension,
} from '@earendil-works/pi-coding-agent';
import { CodemodeSandbox } from '@earendil-works/pi-codemode';

const resources = process.env.DLOW_PET_RESOURCE_DIR;
const cwd = process.argv[2];
const agentDir = join(cwd, 'pi-agent');
assert.equal(process.versions.node, '22.22.0');
assert.equal(process.env.PI_OFFLINE, '1');
const installed = join(await realpath(resources), 'node_modules');
for (const name of [
  '@earendil-works/pi-coding-agent', '@earendil-works/pi-agent-core', '@earendil-works/pi-ai',
  '@earendil-works/pi-tui', '@earendil-works/pi-mcp', '@earendil-works/pi-codemode',
  'playwright-core', 'jiti', 'typebox', 'typebox/value', '@earendil-works/pi-ai/models',
]) {
  // Resolve both sides with the native API (Windows TEMP may be an 8.3 path).
  const file = await realpath(fileURLToPath(import.meta.resolve(name)));
  const local = relative(installed, file);
  assert.ok(local && local !== '..' && !local.startsWith('..' + sep) && !isAbsolute(local), name);
  await import(name);
}
assert.equal(typeof createRequire(import.meta.url)('node-pty').spawn, 'function');
await mkdir(join(agentDir, 'extensions'), { recursive: true });
await writeFile(join(cwd, 'fixture.txt'), 'm0-real-file-content\n');
await writeFile(join(agentDir, 'extensions', 'probe.ts'), `
import { Type } from 'typebox';
import { createEventBus, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { readFile } from 'node:fs/promises';
export default function (pi: ExtensionAPI) {
  const bus = createEventBus();
  pi.registerTool({
    name: 'm0_packaging_probe', label: 'M0 probe', description: 'Read a real fixture file',
    parameters: Type.Object({ path: Type.String() }),
    async execute(_id, { path }) {
      const text = await readFile(path, 'utf8');
      bus.emit('m0:read', text);
      return { content: [{ type: 'text', text }], details: { bytes: text.length } };
    },
  });
}
`);
const loader = new DefaultResourceLoader({
  cwd, agentDir, packageCommandOutput: 'capture',
  settingsManager: SettingsManager.inMemory({ packages: [] }),
  noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
});
await loader.reload();
const loaded = loader.getExtensions();
assert.deepEqual(loaded.errors, []);
const extension = loaded.extensions.find((item) => item.tools.has('m0_packaging_probe'));
assert.ok(extension, 'The external TypeScript extension must register its tool via jiti');
const result = await extension.tools.get('m0_packaging_probe').definition.execute(
  'm0-real-call', { path: join(cwd, 'fixture.txt') }, new AbortController().signal, () => {}, {},
);
assert.equal(result.content[0].text, 'm0-real-file-content\n');
// The same public SDK factories used by M2 are available, without enabling them in the app.
assert.ok(createMcpExtension());
assert.ok(createCodemodeExtension());
assert.ok(createToolSearchExtension());
assert.ok(createEventBus());

const toolPaths = {};
for (const name of ['rg', 'fd']) {
  const binary = join(resources, 'code-tools', name + (process.platform === 'win32' ? '.exe' : ''));
  if (process.platform === 'win32') {
    const matches = execFileSync(join(process.env.SystemRoot, 'System32/where.exe'), [name], { encoding: 'utf8' });
    assert.equal(await realpath(matches.trim().split(/\r?\n/)[0]), await realpath(binary));
  }
  assert.match(execFileSync(name, ['--version'], { encoding: 'utf8' }), name === 'rg' ? /ripgrep 14\.1\.1/ : /fd 10\.3\.0/);
  toolPaths[name] = binary;
}
const grep = await createGrepTool(cwd).execute('m0-grep', { pattern: 'm0-real-file-content', path: cwd });
assert.match(JSON.stringify(grep.content), /fixture\.txt/);
const find = await createFindTool(cwd).execute('m0-find', { pattern: 'fixture.txt', path: cwd });
assert.match(JSON.stringify(find.content), /fixture\.txt/);

// Exercise a real QuickJS WASM instance inside its separate worker.
let workers = 0;
const sandbox = new CodemodeSandbox({ onWorkerStarted: () => { workers++; } });
try {
  sandbox.registerTool({ name: 'read_fixture', execute: () => readFile(join(cwd, 'fixture.txt'), 'utf8') });
  const code = await sandbox.execute('text(await tools.read_fixture({}));');
  assert.equal(code.ok, true, JSON.stringify(code));
  assert.match(JSON.stringify(code), /m0-real-file-content/);
  assert.equal(workers, 1);
} finally {
  await sandbox.close();
}
// Call the image worker directly so an in-process fallback cannot mask a missing worker/WASM.
const sdk = dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent')));
const imageWorker = new Worker(join(sdk, 'utils/image-resize-worker.js'));
try {
  const response = new Promise((resolve, reject) => {
    imageWorker.once('message', resolve);
    imageWorker.once('error', reject);
    imageWorker.once('exit', (code) => reject(new Error(`Image worker exited before its response: ${code}`)));
  });
  const png = new Uint8Array(await readFile(process.argv[3]));
  imageWorker.postMessage({ inputBytes: png, mimeType: 'image/png', options: { maxWidth: 32, maxHeight: 32 } });
  const image = await response;
  assert.equal(image.error, undefined);
  assert.equal(image.result.width, 32);
  assert.equal(image.result.height, 32);
} finally {
  await imageWorker.terminate();
}
console.log(JSON.stringify({ node: process.versions.node, extension: extension.path, toolPaths, codemodeWorkers: workers, imageWidth: 32 }));
