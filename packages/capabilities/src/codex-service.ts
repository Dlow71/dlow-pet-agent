import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { computerUseStatus, selectComputerUseRoute } from 'codex-computer-use-mcp/dist/direct-service.js';
import { DirectSessionExecutor } from 'codex-computer-use-mcp/dist/session-executor.js';
import { createOfficialCuaReplSession } from 'codex-computer-use-mcp/dist/direct-broker.js';

// A private, host-owned sidecar. No model, user-supplied executable, or credential is accepted.
const stateRoot = resolve(process.argv[2]);
const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
const executor = new DirectSessionExecutor({
  createSession: (options) => createOfficialCuaReplSession({
    ...options,
    onSpawn: (pid) => send({ kind: 'process', pid }),
  }),
});
const pending = new Map<string, AbortController>();
let closing = false;

async function close(): Promise<void> {
  if (closing) return;
  closing = true;
  for (const controller of pending.values()) controller.abort();
  try { await executor.close(); } finally { process.exit(0); }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', async (line) => {
  if (line.length > 100000) { void close(); return; }
  let request: { id?: string; method?: string; params?: Record<string, any> };
  try { request = JSON.parse(line); } catch { return; }
  if (request.method === 'close') { void close(); return; }
  if (closing || typeof request.id !== 'string' || pending.has(request.id)) return;
  const controller = new AbortController();
  pending.set(request.id, controller);
  try {
    let result: unknown;
    const route = selectComputerUseRoute(stateRoot);
    if (request.method === 'status') {
      const status = computerUseStatus(route, stateRoot);
      result = {
        supported: true,
        available: route.kind === 'cua_repl' && status.brokerVerified === true,
        route: route.kind,
        adapterVersion: '0.7.1',
        brokerVersion: status.brokerVersion ?? null,
        clientBuild: status.clientBuild ?? null,
        error: route.kind !== 'cua_repl'
          ? 'Open the official Codex/ChatGPT app and set up its unified Computer Use runtime.'
          : status.brokerError ?? null,
      };
    } else {
      if (route.kind !== 'cua_repl') throw new Error('The unified Codex Computer Use runtime is not installed. Open Codex/ChatGPT and finish Computer Use setup.');
      if (request.method === 'describe') {
        result = { tools: route.official.tools, instructions: route.official.instructions ?? '' };
      } else if (request.method === 'execute') {
        const { tool, arguments: args } = request.params ?? {};
        if (!['js', 'js_reset'].includes(tool) || !args || typeof args !== 'object' || Array.isArray(args))
          throw new Error('Invalid Computer Use request');
        if (Object.keys(args).some((key) => tool === 'js_reset' || !['code', 'title', 'timeout_ms'].includes(key)))
          throw new Error('Unsupported Computer Use argument');
        if (JSON.stringify(args).length > 70000) throw new Error('Computer Use request is too large');
        if (tool === 'js' && args.code !== undefined && (typeof args.code !== 'string' || args.code.length > 64000))
          throw new Error('Computer Use code must contain at most 64000 characters');
        if (args.timeout_ms !== undefined && (!Number.isInteger(args.timeout_ms) || args.timeout_ms < 1 || args.timeout_ms > 60000))
          throw new Error('Computer Use execution timeout must be between 1 and 60000 milliseconds');
        if (args.title !== undefined && (typeof args.title !== 'string' || !args.title.length || [...args.title].length > 80))
          throw new Error('Computer Use title must contain 1–80 characters');
        result = await executor.execute(tool, args, {
          stateRoot,
          signal: controller.signal,
          // Credentials and arbitrary forms are completed in the official application.
          onElicitation: async () => ({ action: 'decline' }),
        });
      } else throw new Error('Unknown Computer Use service method');
    }
    if (!controller.signal.aborted) send({ kind: 'response', id: request.id, ok: true, result });
  } catch (error) {
    send({ kind: 'response', id: request.id, ok: false, error: String(error instanceof Error ? error.message : 'Computer Use failed').slice(0, 6000) });
  } finally { pending.delete(request.id); }
});
input.on('close', () => { void close(); });
process.on('SIGTERM', () => { void close(); });
process.on('SIGINT', () => { void close(); });
send({ kind: 'ready' });
