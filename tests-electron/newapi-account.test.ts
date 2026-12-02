/** HTTP fixtures exercise real account/settings/credential behavior; no production secrets. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Account } from '../apps/desktop/electron/account';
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
  const stats = { keyRequests: 0, failCatalogue: false, platform: false };
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const u = new URL(req.url!, 'http://localhost');
    let value: any;
    const uid = Number(req.headers['new-api-user']);
    if (u.pathname === '/api/user/login') {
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
    login: (name = 'test') =>
      account.login(`http://127.0.0.1:${(server.address() as any).port}`, name, 'test-password'),
    close: async () => {
      store.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('account provisioning is scoped, idempotent, restorable and keeps secrets private', async () => {
  const f = await fixture();
  const { account, settings, credentials, tokens, stats } = f;
  try {
    await f.login();
    await account.setupAgent(settings);
    const first = settings.get();
    assert.equal(first.modelProviders!.length, 2);
    assert.equal(first.provider.model, 'gpt-6.1-sol');
    assert.equal(account.view.agentConnection?.status, 'ready');
    assert.equal(tokens.length, 2);
    assert.notEqual(
      await credentials.load({ ...first.provider, providerId: first.modelProviders![0].id }),
      await credentials.load({ ...first.provider, providerId: first.modelProviders![1].id }),
    );
    assert(!JSON.stringify(first).includes('sk-fixture-private'));
    assert(!JSON.stringify(account.view).includes('session=fixture'));
    await account.setupAgent(settings);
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
    await account.refresh();
    assert.equal(account.view.agentConnection?.status, 'ready');
    const restarted = new Account(f.system);
    await restarted.restore(settings);
    assert.equal(restarted.view.status, 'signed_in');
    assert.equal(restarted.view.agentConnection?.suppliers, 2);
    await account.logout(settings);
    assert(settings.get().modelProviders!.every((p) => !p.enabled));
    assert.equal(settings.get().provider.hasApiKey, false);
    await assert.rejects(credentials.load(first.provider), /Configure your API key/);
  } finally {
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
