import { createInterface } from 'node:readline';
import { readFile, readdir, mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, join, dirname, relative, isAbsolute } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Only use the user's installed official runtime. No OpenAI binaries are redistributed.
const stateRoot = resolve(process.argv[2]);
const cache = join(homedir(), '.codex', 'plugins', 'cache', 'openai-bundled');
const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
let client: Client | undefined;
let transport: StdioClientTransport | undefined;
let catalog: Awaited<ReturnType<Client['listTools']>> | undefined;
let instructions = '';
let closing = false;

async function newestFiles(root: string, file: string): Promise<string[]> {
  try {
    return (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))
      .map((entry) => join(root, entry.name, file));
  } catch { return []; }
}

async function ensure(): Promise<void> {
  if (client) return;
  let selected: { node: string; launcher: string; repl: string; env: Record<string, string> } | undefined;
  for (const path of await newestFiles(join(cache, 'unified-computer-use'), '.mcp.json')) {
    try {
      const server = JSON.parse(await readFile(path, 'utf8')).mcpServers?.cua_repl;
      if (server?.enabled === false || !server?.env?.SKY_CUA_NATIVE_PIPE_DIRECTORY) continue;
      const node = await realpath(server.command);
      const bin = dirname(node);
      const officialRoot = await realpath(join(homedir(), 'AppData', 'Local', 'OpenAI', 'Codex', 'runtimes', 'cua_node'));
      const installed = relative(officialRoot, node);
      if (isAbsolute(installed) || installed.startsWith('..')) continue;
      const launcher = await realpath(join(bin, 'node_modules', '@oai', 'cua-repl', 'bin', 'cua-repl.mjs'));
      const repl = await realpath(join(bin, 'node_repl.exe'));
      const local = relative(bin, launcher);
      if (isAbsolute(local) || local.startsWith('..') || !node.toLowerCase().endsWith('node.exe') || dirname(repl).toLowerCase() !== bin.toLowerCase()) continue;
      // Copy the documented runtime settings, never arbitrary configuration or credentials.
      const env: Record<string, string> = {};
      for (const name of ['SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'PATH', 'COMSPEC', 'PATHEXT']) {
        if (process.env[name]) env[name] = process.env[name]!;
      }
      env.NODE_REPL_NODE_PATH = node;
      env.NODE_REPL_NODE_MODULE_DIRS = join(bin, 'node_modules');
      env.NODE_REPL_TRUSTED_CODE_PATHS = join(bin, 'node_modules');
      env.NODE_REPL_TRUSTED_SERVICES = JSON.stringify({ sky: '@oai/sky/service' });
      env.NODE_REPL_JS_BANNER = "globalThis.sky = (await import('@oai/sky')).sky;";
      env.CUA_REPL_NODE_REPL_PATH = repl;
      env.CUA_REPL_ENABLED_SURFACES = 'computer';
      env.SKY_CUA_NATIVE_PIPE = '1';
      env.SKY_CUA_NATIVE_PIPE_DIRECTORY = server.env.SKY_CUA_NATIVE_PIPE_DIRECTORY;
      env.NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS = '3000';
      selected = { node, launcher, repl, env };
      break;
    } catch { /* Try the next installed official runtime. */ }
  }
  if (!selected) throw new Error('Open the official Codex/ChatGPT app and set up its Windows Computer Use runtime.');
  for (const path of await newestFiles(join(cache, 'computer-use'), 'docs/api.md')) {
    try {
      const root = dirname(path);
      instructions = (await Promise.all(['guidance.md', 'api.md', 'confirmations.md'].map((name) => readFile(join(root, name), 'utf8')))).join('\n\n');
      break;
    } catch { /* Incomplete plugin installation. */ }
  }
  if (!instructions) throw new Error('The official Windows Computer Use instructions are missing. Open Codex/ChatGPT to finish setup.');
  await mkdir(stateRoot, { recursive: true });
  const connection = new StdioClientTransport({ command: selected.node, args: [selected.launcher], cwd: stateRoot, env: selected.env, stderr: 'pipe' });
  const candidate = new Client({ name: 'dlowapi-windows-computer', version: '0.3.0' });
  try {
    await candidate.connect(connection, { timeout: 45000 });
    catalog = await candidate.listTools();
    if (!['js', 'js_reset'].every((name) => catalog!.tools.some((tool) => tool.name === name))) throw new Error('Unsupported official Computer Use tool catalog');
    client = candidate;
    transport = connection;
  } catch (error) { await connection.close(); throw error; }
}

async function close(): Promise<void> {
  if (closing) return;
  closing = true;
  try { await client?.close(); await transport?.close(); } finally { process.exit(0); }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
let sequence = Promise.resolve();
input.on('line', (line) => {
  if (line.length > 100000) { void close(); return; }
  let request: any;
  try { request = JSON.parse(line); } catch { return; }
  if (request.method === 'close') { void close(); return; }
  sequence = sequence.then(async () => {
    if (closing || typeof request.id !== 'string') return;
    try {
      await ensure();
      let result: unknown;
      if (request.method === 'status') {
        // Verify the actual native service connection; finding files alone is insufficient.
        const probe = await client!.callTool({ name: 'js', arguments: { code: 'await sky.list_windows();', title: 'Check Computer Use', timeout_ms: 15000 } }, undefined, { timeout: 25000 });
        if (probe.isError) throw new Error('The official Windows Computer Use service is unavailable. Open Codex/ChatGPT and try again.');
        result = { supported: true, available: true, route: 'windows-sky', adapterVersion: 'official-sdk', error: null };
      } else if (request.method === 'describe') {
        result = { instructions, tools: catalog!.tools.filter((tool) => ['js', 'js_reset'].includes(tool.name)).map((tool) => ({ ...tool, description: tool.name === 'js' ? 'Control Windows apps with the official sky API. sky is already initialized. Use the API and observation/action workflow below. Use nodeRepl.write for text. Screenshots from get_window_state are displayed automatically.' : tool.description })) };
      } else if (request.method === 'execute') {
        const { tool, arguments: args } = request.params ?? {};
        if (!['js', 'js_reset'].includes(tool) || !args || Array.isArray(args) || typeof args !== 'object') throw new Error('Invalid Computer Use request');
        if (Object.keys(args).some((key) => tool === 'js_reset' || !['code', 'title', 'timeout_ms'].includes(key))) throw new Error('Unsupported Computer Use argument');
        if (tool === 'js' && (typeof args.code !== 'string' || args.code.length > 64000)) throw new Error('Invalid Computer Use code');
        if (args.timeout_ms !== undefined && (!Number.isInteger(args.timeout_ms) || args.timeout_ms < 1 || args.timeout_ms > 60000)) throw new Error('Invalid Computer Use timeout');
        result = await client!.callTool({ name: tool, arguments: args }, undefined, { timeout: 90000 });
      } else throw new Error('Unknown Computer Use service method');
      if (!closing) send({ kind: 'response', id: request.id, ok: true, result });
    } catch (error) {
      if (request.method === 'status') send({ kind: 'response', id: request.id, ok: true, result: { supported: true, available: false, error: error instanceof Error ? error.message.slice(0, 1000) : 'Computer Use unavailable' } });
      else send({ kind: 'response', id: request.id, ok: false, error: error instanceof Error ? error.message.slice(0, 6000) : 'Computer Use failed' });
    }
  });
});
input.on('close', () => { void close(); });
process.on('SIGTERM', () => { void close(); });
process.on('SIGINT', () => { void close(); });
send({ kind: 'ready' });
