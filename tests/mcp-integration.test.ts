import { expect, test } from 'bun:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { RuntimeClient } from './helpers/runtime-client';

for (const mode of ['direct', 'deferred', 'codemode']) {
  test(`native MCP ${mode} discovers and calls a real stdio server through the Pi tool pipeline`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'dlow-mcp-')); const runtime = new RuntimeClient(root);
    const marker = join(root, 'calls.txt'); const bodies: any[] = []; let step = 0;
    writeFileSync(join(root, 'pi-agent', 'mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: resolve('apps/desktop/resources', process.platform === 'win32' ? 'node.exe' : 'node'), args: [resolve('tests/fixtures/mcp-server.mjs'), marker], exposure: mode } } }));
    const server = createServer(async (req, res) => {
      let bytes = ''; for await (const chunk of req) bytes += chunk;
      const body = JSON.parse(bytes); bodies.push(body);
      const names = (body.tools ?? []).map((t: any) => t.function.name);
      const discovery = mode === 'deferred' && step === 0;
      const name = discovery ? 'tool_search' : mode === 'codemode' ? 'codemode' : 'mcp__fixture__add';
      const done = step++ >= (mode === 'deferred' ? 2 : 1);
      if (!done) expect(names).toContain(name);
      const args = discovery ? { query: 'mcp__fixture__add' } : mode === 'codemode' ? { code: "const matches = await searchTools('add'); text(await tools.mcp__fixture__add({a:19,b:23}));" } : { a: 19, b: 23 };
      const delta = done ? { role: 'assistant', content: 'Verified actual sum.' } : { role: 'assistant', tool_calls: [{ index: 0, id: `call${step}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: done ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    try {
      const sessionId = randomUUID(), requestId = randomUUID();
      await runtime.request('submit', { sessionId, requestId, message: 'Add 19 and 23 using MCP.', model: 'fixture', baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, hostCredential: 'host-mcp-only-key', capabilities: { subagents: false } });
      try { await runtime.until(() => runtime.events.some(e => e.runId === requestId && ['run.completed', 'run.failed'].includes(e.type)), 20000); }
      catch (error) { throw new Error(JSON.stringify({ events: runtime.events, diagnostic: runtime.diagnostic, bodies }), { cause: error }); }
      expect(runtime.events.find(e => e.runId === requestId && ['run.completed', 'run.failed'].includes(e.type))?.type).toBe('run.completed');
      expect(readFileSync(marker, 'utf8')).toBe('42\n');
      expect(JSON.stringify(bodies)).toContain('actual sum=42');
      const display = runtime.events.filter(e => e.type === 'message.started' && e.payload.message?.tool).map(e => e.payload.message.tool);
      expect(display.some(t => mode === 'codemode' ? t.category === 'codemode' && t.script.includes('tools.mcp__fixture__add') : t.category === 'mcp' && t.source === 'fixture')).toBe(true);
      const status = await runtime.request('mcp_status'); expect(status.servers[0]).toMatchObject({ name: 'fixture', state: 'connected', exposure: mode, toolCount: 1 });
      const engine = runtime.events.filter(e => e.type === 'resources.commands').at(-1)?.payload.engine;
      expect(engine).toMatchObject({ sdkVersion: '1.6.1', mcpServerCount: 1, mcpToolCount: 1 });
      if (mode !== 'direct') expect(bodies[0].tools.some((t: any) => t.function.name === 'mcp__fixture__add')).toBe(false);
      expect(JSON.stringify(runtime.writes)).not.toContain('host-mcp-only-key');
    } finally { await runtime.close(); server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  }, 30000);
}
