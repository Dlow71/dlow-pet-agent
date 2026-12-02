import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { ModelProxy, runtimeModelInput } from '../apps/desktop/electron/model-proxy';

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });
async function upstream(handler: Parameters<typeof createServer>[0]) {
  const server = createServer(handler); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  cleanups.push(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

for (const [api, suffix] of [['openai-completions', 'chat/completions'], ['openai-responses', 'responses'], ['anthropic-messages', 'v1/messages']]) {
  test(`Host proxy streams ${api}, injects credentials and rejects invalid tokens`, async () => {
    let received = false;
    const origin = await upstream(async (req, res) => {
      expect(req.url).toBe(`/v1/${suffix.replace(/^v1\//, '')}`);
      expect(req.headers[api === 'anthropic-messages' ? 'x-api-key' : 'authorization']).toBe(api === 'anthropic-messages' ? 'host-only-secret' : 'Bearer host-only-secret');
      let body = ''; for await (const part of req) body += part;
      expect(JSON.parse(body)).toEqual({ model: 'fixture', stream: true }); received = true;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      setTimeout(() => res.end('data: second\n\n'), 40);
    });
    const proxy = new ModelProxy(); cleanups.push(() => proxy.close());
    const route = await proxy.register({ baseUrl: origin + '/v1', api, apiKey: 'host-only-secret' });
    expect(route.proxyToken).toMatch(/^[a-f0-9]{64}$/);
    const headers = api === 'anthropic-messages' ? { 'x-api-key': route.proxyToken } : { authorization: `Bearer ${route.proxyToken}` };
    expect((await fetch(route.proxyBaseUrl + '/' + suffix, { method: 'POST', headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    expect(received).toBe(false);
    const response = await fetch(route.proxyBaseUrl + '/' + suffix, { method: 'POST', headers, body: JSON.stringify({ model: 'fixture', stream: true }) });
    const reader = response.body!.getReader();
    const first = await reader.read(); expect(new TextDecoder().decode(first.value)).toBe('data: first\n\n');
    let rest = ''; for (;;) { const chunk = await reader.read(); if (chunk.done) break; rest += new TextDecoder().decode(chunk.value); }
    expect(rest).toBe('data: second\n\n'); expect(received).toBe(true);
  });
}

test('native Node client cancellation aborts upstream and shutdown clears routes', async () => {
  const result = await promisify(execFile)(resolve('apps/desktop/resources', process.platform === 'win32' ? 'node.exe' : 'node'), ['--experimental-strip-types', '--no-warnings', resolve('tests/fixtures/model-proxy-cancellation.mts')], { timeout: 5000, windowsHide: true });
  expect(result.stdout).toContain('native cancellation and route cleanup verified');
});

test('provider diagnostics and pasted credentials are removed before the Runtime boundary', async () => {
  const origin = await upstream((_req, res) => { res.write('data: host-only-'); setTimeout(() => res.end('secret\n\n'), 10); });
  const proxy = new ModelProxy(); cleanups.push(() => proxy.close());
  const route = await proxy.register({ baseUrl: origin, apiKey: 'host-only-secret' });
  const response = await fetch(route.proxyBaseUrl + '/responses', { method: 'POST', headers: { authorization: `Bearer ${route.proxyToken}` } });
  expect(await response.text()).toBe('data: [redacted]\n\n');
  const input = runtimeModelInput({ message: 'pasted host-only-secret', provider: { apiKey: 'host-only-secret' }, accessToken: 'account-token', ...route }, 'host-only-secret');
  expect(JSON.stringify(input)).not.toContain('host-only-secret');
  expect(JSON.stringify(input)).not.toContain('account-token');
  expect((input as any).proxyToken).toBe(route.proxyToken);
});

test('provider errors are bounded JSON messages, fully redacted, with no upstream headers', async () => {
  const cases = [
    ['application/json', JSON.stringify({ error: { message: 'invalid host-error-key and host-error-key' } }), 'invalid [redacted] and [redacted]'],
    ['application/problem+json; charset=utf-8', JSON.stringify({ message: 'x'.repeat(500) + 'host-error-key' }), 'x'.repeat(300)],
    ['text/html', '<h1>host-error-key</h1>', 'Model provider request failed'],
    ['application/json', JSON.stringify({ error: { message: 42 } }), 'Model provider request failed'],
    ['application/json', JSON.stringify({ message: 'x'.repeat(5000) + 'host-error-key' }), 'Model provider request failed'],
    ['application/json', '{invalid host-error-key', 'Model provider request failed'],
  ];
  let current = cases[0];
  const origin = await upstream(async (req, res) => { for await (const _ of req) {} res.writeHead(429, { 'content-type': current[0], 'x-secret': 'host-error-key' }); res.end(current[1]); });
  const proxy = new ModelProxy(); cleanups.push(() => proxy.close());
  const route = await proxy.register({ baseUrl: origin, apiKey: 'host-error-key' });
  for (current of cases) {
    const response = await fetch(route.proxyBaseUrl + '/responses', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${route.proxyToken}` } });
    expect(response.status).toBe(429); expect(response.headers.get('x-secret')).toBeNull();
    const text = await response.text(); expect(text).toBe(current[2]); expect(text).not.toContain('host-error-key'); expect(text.length).toBeLessThanOrEqual(300);
  }
});

test('provider JSON errors stop reading at 4 KiB even when the upstream never ends', async () => {
  const origin = await upstream(async (req, res) => { for await (const _ of req) {} res.writeHead(400, { 'content-type': 'application/json' }); res.write('{"message":"' + 'x'.repeat(10000)); });
  const proxy = new ModelProxy(); cleanups.push(() => proxy.close());
  const route = await proxy.register({ baseUrl: origin, apiKey: 'host-limit-key' });
  const response = await fetch(route.proxyBaseUrl + '/responses', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${route.proxyToken}` }, signal: AbortSignal.timeout(2000) });
  expect(await response.text()).toBe('Model provider request failed');
});
