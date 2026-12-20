/** HTTP fixtures exercise real account/settings/credential behavior; no production secrets. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Account } from '../apps/desktop/electron/account';
import { providerServices } from '../packages/contracts/src/model-catalog';
import { Store } from '../apps/desktop/electron/store';
import { SettingsStore } from '../apps/desktop/electron/settings';
import { Credentials, type SecretStore } from '../apps/desktop/electron/credentials';

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dlow-account-'));
  const secrets = new Map<string, string>();
  const system: SecretStore = {
    read: async (k) => secrets.get(k) ?? null,
    save: async (k, v) => {
      secrets.set(k, v);
    },
    remove: async (k) => {
      secrets.delete(k);
    },
  };
  const tokens: any[] = [];
  const stats = {
    keyRequests: 0,
    failCatalogue: false,
    platform: false,
    browserUnsupported: false,
    browserChallenge: '',
    exchanges: 0,
  };
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const u = new URL(req.url!, 'http://localhost');
    let value: any;
    const uid = Number(req.headers['new-api-user']);
    if (u.pathname === '/api/desktop-auth/config') {
      if (stats.browserUnsupported) {
        res.writeHead(404).end();
        return;
      }
      value = { version: 1, client_id: 'dlow-desktop', authorization_path: '/desktop-connect' };
    } else if (u.pathname === '/api/desktop-auth/token') {
      stats.exchanges++;
      const input = JSON.parse(raw);
      assert.equal(req.headers.cookie, undefined);
      assert.equal(input.client_id, 'dlow-desktop');
      assert.equal(input.grant_type, 'authorization_code');
      assert.equal(input.code, 'a'.repeat(64));
      assert.equal(
        createHash('sha256').update(input.code_verifier).digest('base64url'),
        stats.browserChallenge,
      );
      assert.equal(new URL(input.redirect_uri).hostname, '127.0.0.1');
      res.setHeader('Set-Cookie', 'session=fixture-8; HttpOnly');
      value = { id: 8 };
    } else if (u.pathname === '/api/user/login') {
      assert.equal(JSON.parse(raw).password, 'test-password');
      const id = JSON.parse(raw).username === 'other' ? 9 : 8;
      res.setHeader('Set-Cookie', `session=fixture-${id}; HttpOnly`);
      value = { id };
    } else if (u.pathname === '/api/user/self')
      value = { id: uid, username: 'test', quota: 500000 };
    else if (u.pathname === '/api/status') value = { quota_per_unit: 500000 };
    else if (u.pathname === '/api/subscription/self') value = { all_subscriptions: [] };
    else {
      assert([8, 9].includes(uid));
      assert.equal(req.headers.cookie, `session=fixture-${uid}`);
      if (u.pathname === '/api/user/self/platform') {
        if (!stats.platform) {
          res.statusCode = 404;
          res.end('{}');
          return;
        }
        value = {
          version: 1,
          groups: [
            {
              id: 'alpha',
              name: 'Alpha',
              capabilities: ['text', 'image'],
              models: [
                { id: 'gpt-6.1-sol', capabilities: ['text'] },
                { id: 'vision-chat', capabilities: ['text'] },
                { id: 'gpt-image-2.6', capabilities: ['image'] },
              ],
            },
            {
              id: 'beta',
              name: 'Beta',
              capabilities: ['image'],
              models: [{ id: 'gpt-image-2.6', capabilities: ['image'] }],
            },
          ],
          defaults: {
            text: { group: 'alpha', model: 'vision-chat' },
            image: { group: 'beta', model: 'gpt-image-2.6' },
          },
        };
      } else if (u.pathname === '/api/pricing') value = [];
      else if (u.pathname === '/api/user/self/groups') {
        if (stats.failCatalogue) {
          res.end(JSON.stringify({ success: false }));
          return;
        }
        value = { default: {}, alpha: { display_name: 'Alpha' }, beta: { display_name: 'Beta' } };
      } else if (u.pathname === '/api/user/models') {
        assert.notEqual(u.searchParams.get('group'), 'default');
        value = ['gpt-6.1-sol', 'shared-model'];
      } else if (u.pathname === '/api/token/' && req.method === 'GET') {
        const own = tokens.filter((t) => t.uid === uid);
        value = { items: own, total: own.length };
      } else if (u.pathname === '/api/token/') {
        const t = JSON.parse(raw);
        assert.equal(t.fallback_enabled, false);
        assert.equal(t.cross_group_retry, false);
        assert.notEqual(t.group, 'default');
        value = { ...t, id: tokens.length + 1, status: 1, uid };
        tokens.push(value);
      } else if (u.pathname === '/api/token/batch/keys') {
        stats.keyRequests++;
        value = {
          keys: Object.fromEntries(
            JSON.parse(raw).ids.map((id: number) => {
              assert(tokens.some((t) => t.uid === uid && t.id === id));
              return [String(id), 'sk-fixture-private-' + id];
            }),
          ),
        };
      } else throw Error('Unexpected account fixture route');
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true, data: value }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const store = new Store(root),
    credentials = new Credentials(root, system),
    settings = new SettingsStore(store, credentials);
  const account = new Account(system);
  return {
    tokens,
    stats,
    store,
    credentials,
    settings,
    account,
    system,
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
    login: (name = 'test') =>
      account.login(`http://127.0.0.1:${(server.address() as any).port}`, name, 'test-password'),
    close: async () => {
      account.cancelBrowserLogin();
      store.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('restoring a saved session reads the account credential once across concurrent requests', async () => {
  const f = await fixture();
  try {
    let reads = 0;
    const restarted = new Account({
      ...f.system,
      async read(key) {
        assert.equal(key, 'newapi-account');
        reads++;
        return f.system.read(key);
      },
    });
    await restarted.restore(f.settings);
    assert.equal(reads, 0);
    await f.login();
    await f.account.setupAgent(f.settings);
    await Promise.all([restarted.restore(f.settings), restarted.restore(f.settings)]);
    assert.equal(restarted.view.status, 'signed_in');
    assert.equal(restarted.view.agentConnection?.groups, 2);
    await restarted.restore(f.settings);
    await restarted.refresh();
    assert.equal(reads, 1);
  } finally {
    await f.close();
  }
});

test('restore stays signed out when a saved session has no credential', async () => {
  const f = await fixture();
  try {
    f.store.set('newapi-session-saved', '1');
    await f.account.restore(f.settings);
    assert.equal(f.account.view.status, 'signed_out');
    await assert.rejects(f.account.refresh(), /No saved account session/);
  } finally {
    await f.close();
  }
});

test('a denied restore is not retried in the background and can be requested again', async () => {
  const f = await fixture();
  try {
    await f.login();
    await f.account.setupAgent(f.settings);
    let reads = 0;
    const account = new Account({
      ...f.system,
      async read(key) {
        if (++reads === 1) throw new Error('Access denied');
        return f.system.read(key);
      },
    });
    await assert.rejects(account.restore(f.settings), /Access denied/);
    assert.equal(account.view.status, 'signed_out');
    assert.equal(reads, 1);
    await account.restore(f.settings);
    assert.equal(account.view.status, 'signed_in');
    assert.equal(reads, 2);
  } finally {
    await f.close();
  }
});

test('a delayed credential read cannot restore an account after logout', async () => {
  const f = await fixture();
  try {
    await f.login();
    await f.account.setupAgent(f.settings);
    const saved = await f.system.read('newapi-account');
    let release!: (value: string | null) => void;
    const account = new Account({
      ...f.system,
      read: () => new Promise<string | null>((resolve) => { release = resolve; }),
    });
    const pending = account.restore(f.settings);
    await account.logout(f.settings);
    release(saved);
    await pending;
    assert.equal(account.view.status, 'signed_out');
    assert.equal(f.store.get('newapi-session-saved'), '0');
  } finally {
    await f.close();
  }
});

test('account provisioning is scoped, idempotent, restorable and keeps secrets private', async () => {
  const f = await fixture();
  const { account, settings, credentials, tokens, stats } = f;
  try {
    await f.login();
    await account.setupAgent(settings);
    const first = settings.get();
    assert.equal(first.modelProviders!.length, 2);
    const catalogue = providerServices(first.modelProviders!);
    assert.equal(catalogue.length, 1);
    assert.equal(catalogue[0].name, 'DLOWAPI');
    assert.deepEqual(
      catalogue[0].groups.map((group) => group.name),
      ['Alpha', 'Beta'],
    );
    assert.deepEqual(
      catalogue[0].groups.map((group) => group.accountGroup),
      ['alpha', 'beta'],
    );
    assert.equal(account.view.agentConnection?.suppliers, 1);
    assert.equal(account.view.agentConnection?.groups, 2);
    assert.equal(account.view.agentConnection?.models, 2);
    assert.equal(first.provider.model, 'gpt-6.1-sol');
    assert.equal(account.view.agentConnection?.status, 'ready');
    assert.equal(tokens.length, 2);
    assert.notEqual(
      await credentials.load({ ...first.provider, providerId: first.modelProviders![0].id }),
      await credentials.load({ ...first.provider, providerId: first.modelProviders![1].id }),
    );
    assert(!JSON.stringify(first).includes('sk-fixture-private'));
    assert(!JSON.stringify(account.view).includes('session=fixture'));
    const originalLoad = credentials.load.bind(credentials);
    credentials.load = async () => {
      throw new Error('Unchanged group sync must not read an unused key');
    };
    await account.setupAgent(settings);
    credentials.load = originalLoad;
    assert.equal(tokens.length, 2);
    assert.equal(
      stats.keyRequests,
      1,
      'Fetch all new keys once and reuse saved credentials on sync',
    );
    assert.deepEqual(
      settings.get().modelProviders!.map((p) => p.id),
      first.modelProviders!.map((p) => p.id),
    );
    const grouped = settings.get();
    await settings.save({
      ...grouped,
      modelProviders: grouped.modelProviders!.map((group, index) => ({
        ...group,
        enabled: index === 0,
        service: { ...group.service!, name: 'My DLOWAPI' },
      })),
    });
    await account.setupAgent(settings);
    assert.equal(
      settings.get().modelProviders![1].enabled,
      false,
      'Sync must preserve a manually disabled group',
    );
    assert(settings.get().modelProviders!.every((group) => group.service?.name === 'My DLOWAPI'));
    assert.equal(tokens.length, 2);
    await account.refresh();
    assert.equal(account.view.agentConnection?.status, 'ready');
    const restarted = new Account(f.system);
    await restarted.restore(settings);
    assert.equal(restarted.view.status, 'signed_in');
    assert.equal(restarted.view.agentConnection?.suppliers, 1);
    assert.equal(restarted.view.agentConnection?.groups, 2);
    const disabled = settings.get();
    await settings.save({
      ...disabled,
      modelProviders: disabled.modelProviders!.map((group) => ({ ...group, enabled: false })),
    });
    await account.setupAgent(settings);
    assert(
      settings.get().modelProviders!.every((group) => !group.enabled),
      'Sync must preserve all groups disabled',
    );
    assert.equal(settings.get().provider.enabled, false);
    assert.equal(
      account.view.agentConnection?.groups,
      2,
      'Connected group count includes deliberately disabled groups',
    );
    assert.equal(account.view.agentConnection?.enabledGroups, 0);
    await account.logout(settings);
    assert(settings.get().modelProviders!.every((p) => !p.enabled));
    assert.equal(settings.get().provider.hasApiKey, false);
    await assert.rejects(credentials.load(first.provider), /Configure your API key/);
  } finally {
    await f.close();
  }
});

test('browser login uses PKCE, rejects forged callbacks, privately saves the session and connects models', async () => {
  const f = await fixture();
  let opened = '',
    connected = 0;
  try {
    await f.account.browserLogin(
      f.baseUrl,
      async (url) => {
        opened = url;
      },
      () => {},
      async () => {
        connected++;
        await f.account.setupAgent(f.settings);
      },
    );
    const authorization = new URL(opened);
    f.stats.browserChallenge = authorization.searchParams.get('code_challenge')!;
    assert.equal(authorization.pathname, '/desktop-connect');
    assert.equal(authorization.searchParams.has('code_verifier'), false);
    assert.equal(f.account.view.browserLogin?.phase, 'waiting');
    const callback = new URL(authorization.searchParams.get('redirect_uri')!);
    callback.searchParams.set('code', 'a'.repeat(64));
    callback.searchParams.set('state', 'x'.repeat(43));
    assert.equal((await fetch(callback)).status, 400);
    callback.searchParams.set('state', '界'.repeat(43));
    assert.equal(
      (await fetch(callback)).status,
      400,
      'Non-ASCII state must not crash the listener',
    );
    callback.searchParams.set('state', authorization.searchParams.get('state')!);
    assert.equal(
      (await fetch(callback, { headers: { Origin: 'https://evil.example' } })).status,
      400,
    );
    const response = await fetch(callback);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert(!html.includes('session=fixture') && !html.includes('code_verifier'));
    assert.equal(f.stats.exchanges, 1);
    assert.equal(connected, 1);
    assert.equal(f.account.view.status, 'signed_in');
    assert.equal(f.account.view.agentConnection?.status, 'ready');
    assert(!JSON.stringify(f.account.view).includes('session=fixture'));
    const restored = new Account(f.system);
    await restored.refresh();
    assert.equal(restored.view.status, 'signed_in');
    assert.equal(restored.view.user?.id, 8);
  } finally {
    await f.close();
  }
});

test('browser login cancellation closes the callback and an older server still supports password login', async () => {
  const f = await fixture();
  let opened = '';
  try {
    await f.account.browserLogin(
      f.baseUrl,
      async (url) => {
        opened = url;
      },
      () => {},
      async () => {},
    );
    const callback = new URL(new URL(opened).searchParams.get('redirect_uri')!);
    f.account.cancelBrowserLogin();
    await assert.rejects(fetch(callback));
    assert.equal(f.stats.exchanges, 0);
    f.stats.browserUnsupported = true;
    opened = '';
    await f.account.browserLogin(
      f.baseUrl,
      async (url) => {
        opened = url;
      },
      () => {},
      async () => {},
    );
    assert.equal(opened, '');
    assert.equal(f.account.view.browserLogin?.phase, 'error');
    await f.login();
    assert.equal(f.account.view.status, 'signed_in');
    assert.equal(f.account.view.browserLogin, undefined);
  } finally {
    await f.close();
  }
});

test('startup credential restoration cannot cancel a newer browser sign-in', async () => {
  const f = await fixture();
  let release!: (value: string | null) => void;
  let restarted: Account | undefined;
  try {
    await f.login();
    await f.account.setupAgent(f.settings);
    const saved = await f.system.read('newapi-account');
    restarted = new Account({
      ...f.system,
      read: async () =>
        new Promise<string | null>((resolve) => {
          release = resolve;
        }),
    });
    const restoration = restarted.restore(f.settings);
    await restarted.browserLogin(
      f.baseUrl,
      async () => {},
      () => {},
      async () => {},
    );
    release(saved);
    await restoration;
    assert.equal(restarted.view.status, 'signed_out');
    assert.equal(restarted.view.browserLogin?.phase, 'waiting');
  } finally {
    restarted?.cancelBrowserLogin();
    await f.close();
  }
});

test('account switch disconnects old credentials even on a failed catalogue and preserves manual suppliers', async () => {
  const f = await fixture();
  const { account, settings, credentials } = f;
  try {
    await f.login();
    await account.setupAgent(settings);
    const prior = settings.get();
    const manual = {
      ...prior.modelProviders![0],
      id: 'a1111111-1111-1111-1111-111111111111',
      name: 'My model service',
      baseUrl: 'https://manual.example/v1',
    };
    await settings.save(
      { ...prior, modelProviders: [...prior.modelProviders!, manual] },
      undefined,
      undefined,
      { [manual.id]: 'sk-fixture-manual' },
    );
    await f.login('other');
    f.stats.failCatalogue = true;
    await assert.rejects(account.setupAgent(settings), /Account request failed/);
    assert.equal(account.view.agentConnection?.status, 'error');
    assert(
      settings
        .get()
        .modelProviders!.filter((p) => p.id !== manual.id)
        .every((p) => !p.enabled && !p.hasApiKey),
    );
    assert.equal(settings.get().provider.providerId, manual.id);
    await assert.rejects(credentials.load(prior.provider), /Configure your API key/);
    f.stats.failCatalogue = false;
    await account.setupAgent(settings);
    const switched = settings.get();
    assert.equal(switched.modelProviders!.length, 3);
    assert(switched.modelProviders!.some((p) => p.id === manual.id && p.hasApiKey));
    assert(
      !switched.modelProviders!.some((p) => prior.modelProviders!.some((old) => old.id === p.id)),
    );
    await account.logout(settings);
    assert.equal(settings.get().provider.providerId, manual.id);
    assert.equal(await credentials.load(settings.get().provider), 'sk-fixture-manual');
  } finally {
    await f.close();
  }
});

test('platform directory filters pure generation suppliers, preserves vision chat and removes obsolete imported keys', async () => {
  const f = await fixture();
  try {
    await f.login();
    await f.account.setupAgent(f.settings);
    const before = f.settings.get();
    const oldImage = before.modelProviders![1];
    f.stats.platform = true;
    await f.account.setupAgent(f.settings);
    const next = f.settings.get();
    assert.equal(next.modelProviders!.length, 1);
    assert.deepEqual(
      next.modelProviders![0].models.map((m) => m.id),
      ['gpt-6.1-sol', 'vision-chat'],
    );
    await assert.rejects(
      f.credentials.load({ ...before.provider, providerId: oldImage.id }),
      /Configure your API key/,
    );
    await f.account.logout(f.settings);
    await f.login();
    await f.account.setupAgent(f.settings);
    assert.equal(
      f.settings.get().provider.model,
      'vision-chat',
      'Fresh connection uses the account-authorized recommendation',
    );
  } finally {
    await f.close();
  }
});

test('Canvas web fallback is limited to interactive visits on the legacy official gateway', async (t) => {
  const f = await fixture();
  const official = 'https://www.dlowapi.me';
  const fetchLocal = globalThis.fetch;
  const requests: string[] = [];
  try {
    await f.login();
    await assert.rejects(f.account.canvasLogin({ interactive: true }), /not available/);
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      assert.equal(new URL(url).origin, official);
      const path = new URL(url).pathname;
      requests.push(path);
      return fetchLocal(f.baseUrl + path, options);
    });
    await f.account.login(official, 'test', 'test-password');
    requests.length = 0;
    await assert.rejects(f.account.canvasLogin(), /not available/);
    const web = await f.account.canvasLogin({ interactive: true });
    assert.deepEqual(web, { mode: 'web', origin: 'https://canvas.dlowapi.me', userId: 8 });
    assert.deepEqual(requests, ['/api/user/self/platform', '/api/user/self/platform']);
    // A current catalogue with Canvas intentionally disabled is authoritative.
    f.stats.platform = true;
    await assert.rejects(f.account.canvasLogin({ interactive: true }), /not available/);
  } finally {
    await f.close();
  }
});

test('Canvas on a ticket-enabled gateway still binds the session to the signed-in account', async (t) => {
  const f = await fixture();
  const origin = 'https://canvas.example.test';
  try {
    await f.login();
    let challenge = '';
    let user = 8;
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      const reply = (data: unknown, headers?: HeadersInit) =>
        Response.json({ success: true, data }, { headers });
      if (url === f.baseUrl + '/api/user/self/platform') {
        return reply({ version: 1, groups: [], defaults: {}, canvas_url: origin });
      }
      if (url === f.baseUrl + '/api/user/self/platform/canvas-ticket') {
        challenge = JSON.parse(String(options.body)).challenge;
        return reply({ ticket: 'b'.repeat(64), canvas_url: origin });
      }
      assert.equal(url, origin + '/api/auth/platform');
      assert.deepEqual(Object.keys(options.headers!), ['Content-Type']);
      const body = JSON.parse(String(options.body));
      assert.equal(body.ticket, 'b'.repeat(64));
      assert.equal(createHash('sha256').update(body.verifier).digest('hex'), challenge);
      return reply({ configured: true, user: { newapi_user_id: user } },
        { 'Set-Cookie': 'ai_canvas_session=fixture; HttpOnly' });
    });
    assert.deepEqual(await f.account.canvasLogin({ interactive: true }), {
      mode: 'platform', origin, cookie: 'fixture', userId: 8,
    });
    user = 9;
    await assert.rejects(f.account.canvasLogin({ interactive: true }), /identity did not match/);
  } finally {
    await f.close();
  }
});
