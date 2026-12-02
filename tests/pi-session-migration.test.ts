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
  await runtime.request('session_navigate', { sessionId, targetId: user.id });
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
