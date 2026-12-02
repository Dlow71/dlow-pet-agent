import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { ModelProxy } from '../../apps/desktop/electron/model-proxy.ts';

const proxy = new ModelProxy();
let settled!: () => void;
const cancelled = new Promise<void>(resolve => { settled = resolve; });
const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: live\n\n');
  res.on('close', settled);
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
try {
  const route = await proxy.register({ baseUrl: origin, apiKey: 'host-only-key', api: 'openai-completions' });
  const abort = new AbortController();
  const response = await fetch(route.proxyBaseUrl + '/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${route.proxyToken}` }, signal: abort.signal, body: '{}' });
  await response.body!.getReader().read(); abort.abort();
  await Promise.race([cancelled, new Promise((_, reject) => setTimeout(() => reject(Error('Upstream was not aborted')), 2000).unref())]);
  proxy.close();
  const next = await proxy.register({ baseUrl: origin, apiKey: 'host-only-key' });
  assert.notEqual(next.proxyToken, route.proxyToken);
  const missing = await fetch(next.proxyBaseUrl.replace(/[^/]+$/, route.proxyBaseUrl.split('/').at(-1)!) + '/responses', { method: 'POST', headers: { authorization: `Bearer ${next.proxyToken}` } });
  assert.equal(missing.status, 404);
  console.log('native cancellation and route cleanup verified');
} finally { proxy.close(); server.closeAllConnections(); server.close(); }
