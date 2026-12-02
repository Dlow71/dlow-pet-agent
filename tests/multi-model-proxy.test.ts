import { expect, test } from 'bun:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ModelProxy } from '../apps/desktop/electron/model-proxy';
import { nativeFixture } from './helpers/native-fixture';

test('lazy routes load only requested providers, coalesce concurrent resolutions and redact echoed keys', async () => {
  const loads = [0, 0];
  const server = createServer(async (req, res) => { for await (const _ of req) {} res.end(req.headers.authorization); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); const proxy = new ModelProxy();
  try {
    const routes = await Promise.all(loads.map((_, i) => proxy.registerLazy({ baseUrl: `http://127.0.0.1:${(server.address() as any).port}`, providerId: String(i), resolveApiKey: async () => { loads[i]++; await new Promise(r => setTimeout(r, 20)); return `host-only-${i}`; } })));
    expect(loads).toEqual([0, 0]);
    const request = async (i: number) => (await fetch(routes[i].proxyBaseUrl + '/responses', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${routes[i].proxyToken}` } })).text();
    expect(await Promise.all([request(1), request(1), request(1)])).toEqual(Array(3).fill('Bearer [redacted]'));
    expect(loads).toEqual([0, 1]); await request(0); expect(loads).toEqual([1, 1]);
  } finally { proxy.close(); server.closeAllConnections(); server.close(); }
});

test('Host submits only loopback model routes and defers unused credentials.load calls', async () => {
  const result = await nativeFixture('tests/fixtures/expert-panel-probe.ts', ['lazy']);
  expect(result.stdout).toContain('Host lazy multi-model credential boundary verified');
}, 55000);
