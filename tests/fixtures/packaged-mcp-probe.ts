import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { RuntimeClient } from '../helpers/runtime-client';
const resources = resolve(process.argv[2]);
for (const mode of ['direct', 'deferred', 'codemode']) {
  const root = mkdtempSync(join(tmpdir(), 'dlow-packaged-mcp-')), runtime = new RuntimeClient(root, resources);
  const marker = join(root, 'actual-sums.txt'), fixture = join(root, 'mcp-server.mjs'), bodies: any[] = [];
  cpSync(resolve('tests/fixtures/mcp-server.mjs'), fixture); let step = 0;
  writeFileSync(join(root, 'pi-agent', 'mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: join(resources, process.platform === 'win32' ? 'node.exe' : 'node'), args: [fixture, marker], exposure: mode } } }));
  const server = createServer(async (req, res) => {
    let bytes = ''; for await (const chunk of req) bytes += chunk;
    const body = JSON.parse(bytes); bodies.push(body);
    const discovery = mode === 'deferred' && step === 0, done = step++ >= (mode === 'deferred' ? 2 : 1);
    const name = discovery ? 'tool_search' : mode === 'codemode' ? 'codemode' : 'mcp__fixture__add';
    const args = discovery ? { query: 'mcp__fixture__add' } : mode === 'codemode' ? { code: 'text(await tools.mcp__fixture__add({a:19,b:23}));' } : { a: 19, b: 23 };
    const delta = done ? { role: 'assistant', content: 'Actual process result received.' } : { role: 'assistant', tool_calls: [{ index: 0, id: 'call' + step, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: done ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const sessionId = randomUUID(), requestId = randomUUID();
    await runtime.request('submit', { sessionId, requestId, message: 'Calculate actual sum', model: 'fixture', baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, hostCredential: 'PACKAGED_MCP_PRIVATE_KEY', capabilities: { subagents: false } });
    await runtime.until(() => runtime.events.some(e => e.runId === requestId && ['run.completed', 'run.failed'].includes(e.type)), 20000);
    assert.equal(runtime.events.find(e => e.runId === requestId && ['run.completed', 'run.failed'].includes(e.type))?.type, 'run.completed');
    assert.equal(readFileSync(marker, 'utf8'), '42\n'); assert(JSON.stringify(bodies).includes('actual sum=42'));
    const status = await runtime.request('mcp_status'); assert.equal(status.servers[0].state, 'connected'); assert.equal(status.servers[0].toolCount, 1);
    assert(!JSON.stringify(runtime.writes).includes('PACKAGED_MCP_PRIVATE_KEY'));
  } finally { await runtime.close(); server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
console.log('Packaged stdio MCP verified: direct, deferred and Codemode each computed 42 in a real child process outside the repository');
