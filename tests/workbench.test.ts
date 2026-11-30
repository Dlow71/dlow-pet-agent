import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkbenchServer } from '../packages/agent-adapter/src/workbench-server';

test('web workbench uses a one-time bootstrap, HttpOnly instance-scoped sessions, and a fixed command boundary', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dlow-web-'));
  const root = join(directory, 'web');
  mkdirSync(root);
  writeFileSync(join(root, 'pi-web.html'), '<h1>Pi client fixture</h1>');
  writeFileSync(join(directory, 'private.txt'), 'must-not-be-served');
  let calls = 0;
  const server = new WorkbenchServer(root, async (method) => {
    calls++;
    return { method, fixture: true };
  });
  try {
    const url = new URL(await server.open());
    const base = new URL('.', url).href;
    const headers = { Origin: url.origin, 'Content-Type': 'application/json' };
    const invoke = async (method: string, cookie?: string, origin = url.origin) =>
      fetch(`${base}api/invoke`, {
        method: 'POST',
        headers: { ...headers, Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify({ method, args: {} }),
      });
    expect((await invoke('get_snapshot')).status).toBe(401);
    const bootstrap = await fetch(`${base}api/bootstrap`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    expect(bootstrap.status).toBe(200);
    const cookie = bootstrap.headers.get('set-cookie')!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain(`Path=${url.pathname.replace('pi-web.html', '')}`);
    expect((await bootstrap.json()).token).toBeUndefined();
    expect(
      (
        await fetch(`${base}api/bootstrap`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ token: url.hash.slice(1) }),
        })
      ).status,
    ).toBe(401);
    const session = cookie.split(';', 1)[0];
    expect((await invoke('get_snapshot', session, 'https://untrusted.example')).status).toBe(403);
    expect((await invoke('exec_shell', session)).status).toBe(403);
    expect((await invoke('computer_execute', session)).status).toBe(403);
    expect((await invoke('computer_describe', session)).status).toBe(403);
    for (const method of ['get_update_status', 'check_update', 'download_update', 'install_update']) {
      expect((await invoke(method, session)).status).toBe(403);
    }
    expect(calls).toBe(0);
    const result = await invoke('get_snapshot', session);
    expect(result.status).toBe(200);
    expect((await result.json()).result.method).toBe('get_snapshot');
    expect(calls).toBe(1);
    expect(
      (
        await fetch(`${url.origin}/api/invoke`, {
          method: 'POST',
          headers: { ...headers, Cookie: session },
          body: JSON.stringify({ method: 'get_snapshot' }),
        })
      ).status,
    ).toBe(404);
    expect((await fetch(`${base}api/session`, { headers: { Cookie: session } })).status).toBe(200);
    const escaped = await fetch(`${base}%2e%2e/%2e%2e/private.txt`);
    expect(escaped.status).toBe(404);
    expect(await escaped.text()).not.toContain('must-not-be-served');
  } finally {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
