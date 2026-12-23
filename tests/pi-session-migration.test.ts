import { afterEach, expect, test } from 'bun:test';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { RuntimeClient, requestFailure } from './helpers/runtime-client';
import { projectSessionJsonl } from '../packages/contracts/src/session-projection';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });
function client() {
  const root = mkdtempSync(join(tmpdir(), 'dlow-pi-session-'));
  const runtime = new RuntimeClient(root);
  cleanup.push(async () => { await runtime.close(); rmSync(root, { recursive: true, force: true }); });
  return runtime;
}
function reply(response: ServerResponse, content: string) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
}
async function provider(handler: (body: any, response: ServerResponse) => void) {
  const server = createServer(async (req, res) => { let bytes = ''; for await (const part of req) bytes += part; handler(JSON.parse(bytes), res); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  cleanup.push(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
}
const terminal = ['run.completed', 'run.failed', 'run.cancelled'];
async function submit(runtime: RuntimeClient, input: any) {
  const requestId = randomUUID(); await runtime.request('submit', { ...input, requestId });
  await runtime.until(() => runtime.events.some(e => e.runId === requestId && terminal.includes(e.type)));
  expect(runtime.events.find(e => e.runId === requestId && terminal.includes(e.type))?.type).toBe('run.completed');
  return requestId;
}

test('JSONL is 1:1, legacy JSON remains byte-identical, and no credential enters stdin or durable state', async () => {
  const runtime = client(); const sessionId = randomUUID();
  const legacy = { version: 1, id: sessionId, title: 'Old conversation', createdAt: 1, updatedAt: 2, messages: [], requests: { old: { status: 'running' } }, operations: {}, agentMessages: [{ role: 'user', content: 'legacy target 123', timestamp: 1 }] };
  const path = join(runtime.directory, 'sessions', `${sessionId}.json`);
  writeFileSync(path, JSON.stringify(legacy)); const original = readFileSync(path, 'utf8');
  const baseUrl = await provider((body, response) => { expect(JSON.stringify(body.messages)).toContain('legacy target 123'); reply(response, 'Continued legacy target.'); });
  const input = { sessionId, message: 'Continue', baseUrl, hostCredential: 'host-only-integration-key', model: 'fixture', capabilities: { subagents: false } };
  const requestId = await submit(runtime, input);
  const jsonl = join(runtime.directory, 'sessions', `${sessionId}.jsonl`);
  const bytes = readFileSync(jsonl, 'utf8');
  expect(JSON.parse(bytes.split('\n')[0])).toMatchObject({ type: 'session', version: 3, id: sessionId });
  expect(readFileSync(path, 'utf8')).toBe(original);
  expect(projectSessionJsonl(bytes).requests[requestId].status).toBe('completed');
  expect(readdirSync(join(runtime.directory, 'sessions')).sort()).toEqual([`${sessionId}.json`, `${sessionId}.jsonl`]);
  expect(JSON.stringify(runtime.writes)).not.toContain(input.hostCredential);
  expect(bytes).not.toContain(input.hostCredential);
  expect(await requestFailure(runtime.request('submit', { ...input, requestId: randomUUID(), hostCredential: undefined, apiKey: '' }))).toContain('Host credentials are forbidden');
});

test('native compaction, fork and navigation preserve an append-only session tree', async () => {
  const runtime = client(); const sessionId = randomUUID();
  writeFileSync(join(runtime.directory, 'pi-agent', 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 1024 } }));
  const bodies: any[] = [];
  const baseUrl = await provider((body, response) => { bodies.push(body); reply(response, body.tools?.length ? 'Target 123 retained.' : 'Summary target 123.'); });
  const input = { sessionId, hostCredential: 'host-native-session-key', baseUrl, model: 'fixture', capabilities: { subagents: false } };
  await submit(runtime, { ...input, message: 'Remember target 123.' });
  await submit(runtime, { ...input, message: 'Second turn.' });
  await submit(runtime, { ...input, message: '/compact' });
  const file = join(runtime.directory, 'sessions', `${sessionId}.jsonl`);
  const before = readFileSync(file, 'utf8'); expect(before).toContain('"type":"compaction"');
  const side = await runtime.request('side_chat_open', { sessionId });
  await runtime.request('side_chat_submit', { ...input, id: side.id, requestId: randomUUID(), message: 'Check inherited summary.' });
  await runtime.until(() => runtime.events.some(e => e.type === 'side_chat.finished' && e.payload.id === side.id));
  expect(JSON.stringify(bodies.at(-1).messages)).toContain('<summary>');
  expect(readFileSync(file, 'utf8')).toBe(before);
  await runtime.request('side_chat_close', { id: side.id });
  const entries = before.trim().split('\n').map(line => JSON.parse(line));
  const user = entries.find(e => e.type === 'message' && e.message.role === 'user');
  const projected = projectSessionJsonl(before);
  expect(projected.messages.find((m: any) => m.text === 'Remember target 123.')?.entryId).toBe(user.id);
  expect(projected.messages.every((m: any) => !m.entryId || entries.some(e => e.id === m.entryId && e.type === 'message'))).toBe(true);
  const forkId = randomUUID();
  const fork = await runtime.request('session_fork', { sessionId, entryId: user.id, newSessionId: forkId });
  expect(fork.sessionId).toBe(forkId);
  expect(JSON.parse(readFileSync(join(runtime.directory, 'sessions', `${forkId}.jsonl`), 'utf8').split('\n')[0]).id).toBe(forkId);
  expect(readFileSync(file, 'utf8')).toBe(before);
  const navigation = await runtime.request('session_navigate', { sessionId, targetId: user.id });
  expect(navigation.editorText).toBe('Remember target 123.');
  expect(projectSessionJsonl(readFileSync(file, 'utf8')).messages).toEqual([]);
  await submit(runtime, { ...input, message: 'Explore another branch.' });
  const tree = await runtime.request('session_tree', { sessionId });
  expect(tree.tree.length).toBeGreaterThan(0); expect(tree.leafId).toBeTruthy();
  expect(readFileSync(file, 'utf8').startsWith(before)).toBe(true);
  expect(projectSessionJsonl(readFileSync(file, 'utf8')).branchCount).toBeGreaterThan(1);
  expect(JSON.stringify(runtime.writes)).not.toContain(input.hostCredential);
}, 15000);

test('external extension stdout is isolated and native Steer/FollowUp reach the live session', async () => {
  const runtime = client(); const sessionId = randomUUID();
  const extensions = join(runtime.directory, 'pi-agent', 'extensions'); mkdirSync(extensions);
  writeFileSync(join(extensions, 'noise.ts'), `console.log('module noise'); process.stdout.write('non-json dependency output\\n'); export default function(pi) { pi.on('before_agent_start', () => { console.info('extension noise'); }); }`);
  let held: ServerResponse | undefined; let calls = 0;
  const bodies: any[] = [];
  const baseUrl = await provider((body, response) => { bodies.push(body); if (++calls === 1) { held = response; } else reply(response, 'Queue delivered.'); });
  const runId = randomUUID();
  await runtime.request('submit', { sessionId, requestId: runId, message: 'First task.', hostCredential: 'host-queue-key', baseUrl, model: 'fixture', capabilities: { subagents: false } });
  const deadline = Date.now() + 5000; while (!held && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  expect(held).toBeDefined();
  const steer = await runtime.request('steer', { sessionId, runId, message: 'Correct target 456.' });
  expect(steer.steering).toContain('Correct target 456.');
  const follow = await runtime.request('follow_up', { sessionId, runId, message: 'Then verify.' });
  expect(follow.followUp).toContain('Then verify.'); reply(held!, 'First response.');
  await runtime.until(() => runtime.events.some(e => e.runId === runId && terminal.includes(e.type)));
  expect(runtime.events.find(e => e.runId === runId && terminal.includes(e.type))?.type).toBe('run.completed');
  expect(JSON.stringify(bodies)).toContain('Correct target 456.'); expect(JSON.stringify(bodies)).toContain('Then verify.');
  expect((await runtime.request('ping')).protocolVersion).toBe(1);
}, 15000);

test('cancel drains both Pi queues before reusing a session and preserves the partial reply', async () => {
  const runtime = client(), sessionId = randomUUID(), runId = randomUUID();
  const bodies: any[] = [];
  const baseUrl = await provider((body, response) => {
    bodies.push(body);
    if (bodies.length > 1) return reply(response, 'Clean continuation.');
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Partial reply"},"finish_reason":null}]}\n\n');
  });
  const input = { sessionId, hostCredential: 'test-queue-lifetime', baseUrl, model: 'fixture', capabilities: { subagents: false } };
  await runtime.request('submit', { ...input, requestId: runId, message: 'Start task' });
  await runtime.until(() => runtime.events.some(e => e.type === 'message.delta'));
  for (const method of ['steer', 'follow_up']) {
    expect(await requestFailure(runtime.request(method, { sessionId: randomUUID(), runId, message: 'wrong session' }))).toContain('matching');
    await runtime.request(method, { sessionId, runId, message: 'discarded ' + method });
  }
  await runtime.request('cancel', { runId });
  await runtime.until(() => runtime.events.some(e => e.type === 'run.cancelled'));
  await submit(runtime, { ...input, message: 'New user instruction' });
  const transcript = projectSessionJsonl(readFileSync(join(runtime.directory, 'sessions', sessionId + '.jsonl'), 'utf8'));
  expect(bodies.slice(1).some(b => JSON.stringify(b.messages).includes('discarded'))).toBe(false);
  expect(bodies).toHaveLength(2);
  expect(transcript.messages.some((m: any) => m.text === 'Partial reply' && m.status !== 'streaming')).toBe(true);
  expect(transcript.messages.at(-1).text).toBe('Clean continuation.');
  expect(runtime.events.filter(e => e.type === 'queue.updated' && e.runId === runId).at(-1)?.payload)
    .toEqual({ steering: [], followUp: [] });
}, 15000);

test('a final length stop keeps the partial answer and never records a successful run', async () => {
  const runtime = client(), sessionId = randomUUID(), requestId = randomUUID();
  const baseUrl = await provider((_, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Incomplete code"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n');
  });
  await runtime.request('submit', { sessionId, requestId, message: 'Generate code', hostCredential: 'test-length',
    baseUrl, model: 'fixture', provider: { autoCompact: false }, capabilities: { subagents: false } });
  await runtime.until(() => runtime.events.some(e => terminal.includes(e.type)));
  const doc = projectSessionJsonl(readFileSync(join(runtime.directory, 'sessions', sessionId + '.jsonl'), 'utf8'));
  expect(doc.requests[requestId].status).toBe('failed');
  expect(doc.requests[requestId].error).toMatch(/limit/i);
  expect(doc.messages.at(-1)).toMatchObject({ status: 'failed', text: 'Incomplete code' });
  expect(runtime.events.filter(e => terminal.includes(e.type)).map(e => e.type)).toEqual(['run.failed']);
});

test('long coding runs persist tool output without copying all previous results on every event', async () => {
  const runtime = client(), sessionId = randomUUID();
  const workspace = join(runtime.directory, 'project');
  mkdirSync(workspace);
  const text = 'repeatable-file-content\n'.repeat(450);
  writeFileSync(join(workspace, 'data.txt'), text);
  const count = 12;
  let calls = 0;
  const baseUrl = await provider((_, response) => {
    if (++calls > count) return reply(response, 'End of reads.');
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'read-' + calls, type: 'function',
      function: { name: 'read', arguments: JSON.stringify({ path: 'data.txt' }) } }] };
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) +
      '\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
  });
  const input = { sessionId, message: 'Read the file', hostCredential: 'test-long-run', baseUrl, model: 'fixture',
    workspace: { root: workspace, commands: false }, capabilities: { subagents: false } };
  await submit(runtime, input);
  const bytes = readFileSync(join(runtime.directory, 'sessions', sessionId + '.jsonl'), 'utf8');
  console.info('Coding transcript size (12 reads):', Buffer.byteLength(bytes), 'bytes');
  const document = projectSessionJsonl(bytes);
  const results = document.messages.filter((m: any) => m.role === 'tool');
  expect(results).toHaveLength(count);
  expect(results.every((m: any) => m.text.includes('repeatable-file-content') && m.tool.status === 'completed' && m.entryId)).toBe(true);
  const entries = bytes.trimEnd().split('\n');
  const beforeLast = projectSessionJsonl(entries.slice(0, -1).join('\n'));
  expect(beforeLast.messages).toEqual(document.messages);
  const forkId = randomUUID();
  await runtime.request('session_fork', { sessionId, entryId: results[4].entryId, newSessionId: forkId });
  const fork = projectSessionJsonl(readFileSync(join(runtime.directory, 'sessions', forkId + '.jsonl'), 'utf8'));
  expect(fork.messages.filter((m: any) => m.role === 'tool')).toEqual(results.slice(0, 5));
  expect(fork.id).toBe(forkId);
  const navigated = await runtime.request('session_navigate', { sessionId, targetId: results[4].entryId });
  expect(navigated.cancelled).toBe(false);
  const restored = projectSessionJsonl(readFileSync(join(runtime.directory, 'sessions', sessionId + '.jsonl'), 'utf8'));
  expect(restored.messages.filter((m: any) => m.role === 'tool')).toEqual(results.slice(0, 5));
  expect(Buffer.byteLength(bytes)).toBeLessThan(10 * count * Buffer.byteLength(text));
}, 20000);

test('workspace admission handles immediate cancellation and refreshes command permission in both directions', async () => {
  const runtime = client(), sessionId = randomUUID();
  const root = join(runtime.directory, 'project');
  mkdirSync(root);
  const shell = process.platform === 'win32' ? 'powershell' : 'bash';
  const available: boolean[] = [];
  const baseUrl = await provider((body, response) => {
    available.push(body.tools.some((t: any) => t.function.name === shell));
    reply(response, 'Recorded capabilities.');
  });
  const input = { sessionId, hostCredential: 'test-admission', baseUrl, model: 'fixture',
    capabilities: { subagents: false }, message: 'Inspect available tools' };
  await submit(runtime, { ...input, workspace: { root, commands: false } });
  // Send both RPCs back to back, bypassing only the asynchronous fixture registration.
  const admitted = runtime.writes.find((w: any) => w.method === 'submit') as any;
  const requestId = randomUUID();
  const start = runtime.request('submit', { ...admitted.params, requestId });
  const cancel = runtime.request('cancel', { runId: requestId });
  await start;
  expect(await cancel).toEqual({ requested: true });
  await runtime.until(() => runtime.events.some(e => e.runId === requestId && terminal.includes(e.type)));
  expect(runtime.events.find(e => e.runId === requestId && terminal.includes(e.type))?.type).toBe('run.cancelled');
  expect(await runtime.request('cancel', { runId: requestId })).toEqual({ requested: false });
  for (const commands of [true, false])
    await submit(runtime, { ...input, workspace: { root, commands } });
  expect(available).toEqual([false, true, false]);
}, 15000);

test('cancellation during a Pi input hook prevents the later model call', async () => {
  const runtime = client(), sessionId = randomUUID(), requestId = randomUUID();
  const extensions = join(runtime.directory, 'pi-agent', 'extensions');
  mkdirSync(extensions);
  writeFileSync(join(extensions, 'hold-input.ts'), `export default function(pi) {
    pi.on('input', async (_, ctx) => {
      ctx.ui.notify('input hook waiting');
      await new Promise(resolve => setTimeout(resolve, 300));
      return { action: 'continue' };
    });
  }`);
  let calls = 0;
  const baseUrl = await provider((_, response) => { calls++; reply(response, 'Unexpected request'); });
  await runtime.request('submit', { sessionId, requestId, message: 'Cancel during input',
    hostCredential: 'test-preflight', baseUrl, model: 'fixture', capabilities: { subagents: false } });
  await runtime.until(() => runtime.events.some(e => e.type === 'extension.notify' && e.payload.message === 'input hook waiting'));
  await runtime.request('cancel', { runId: requestId });
  await runtime.until(() => runtime.events.some(e => e.runId === requestId && terminal.includes(e.type)));
  expect(runtime.events.filter(e => terminal.includes(e.type)).map(e => e.type)).toEqual(['run.cancelled']);
  expect(calls).toBe(0);
}, 15000);
