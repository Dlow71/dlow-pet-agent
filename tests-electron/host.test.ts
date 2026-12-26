import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer, type ServerResponse } from 'node:http';
import { Store } from '../apps/desktop/electron/store';
import {
  Credentials,
  credentialBinding,
  type SecretStore,
} from '../apps/desktop/electron/credentials';
import { SettingsStore } from '../apps/desktop/electron/settings';
import { Host, validateComputer, type NativeActions } from '../apps/desktop/electron/host';
import { Vault } from '../apps/desktop/electron/vault';
import { Worker, workerEnvironment } from '../apps/desktop/electron/runtime';
import { uuid, atomicWrite } from '../apps/desktop/electron/util';
import { accountView } from '../apps/desktop/electron/account';
import { providerServices } from '../packages/contracts/src/model-catalog';

const resources = resolve('apps/desktop/resources');

test('legacy and manual reasoning migrate to high on read and persist without enabling unsupported models', async () => {
  const root = directory(), system = secrets(), store = new Store(root);
  try {
    const settings = new SettingsStore(store, new Credentials(root, system.store));
    const initial = settings.get();
    assert.equal(initial.provider.reasoning, 'high');
    for (const configurationMode of [undefined, 'manual'] as const) {
      const parameters = { reasoning: 'off', reasoningLevels: ['off', 'low', 'high'], configurationMode };
      const group = initial.modelProviders![0];
      store.set('settings', JSON.stringify({ ...initial, provider: { ...initial.provider, ...parameters }, modelProviders: [{ ...group, models: [{ ...group.models[0], ...parameters }] }] }));
      const migrated = settings.get();
      assert.equal(migrated.provider.reasoning, 'high');
      assert.deepEqual(migrated.provider.reasoningLevels, ['low', 'high']);
      await settings.save(migrated);
      assert.equal(JSON.parse(store.get('settings')!).provider.reasoning, 'high');
    }
    const unsupported = { reasoning: 'disabled', reasoningLevels: ['disabled'] };
    store.set('settings', JSON.stringify({ ...initial, provider: { ...initial.provider, ...unsupported }, modelProviders: [{ ...initial.modelProviders![0], models: [{ ...initial.modelProviders![0].models[0], ...unsupported }] }] }));
    assert.equal(settings.get().provider.reasoning, 'disabled');
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('smart models resolve in Host, preserve sparse overrides and reach real Pi transport without token truncation', async () => {
  const root = directory(), system = secrets();
  const host = new Host(root, resources, 'test', native, new Credentials(root, system.store));
  let received: any;
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer FIXTURE_SMART_KEY');
    if (req.method === 'GET') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'glm-5.2' }] })); return; }
    let body = ''; for await (const part of req) body += part; received = JSON.parse(body);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    chunk(res, { role: 'assistant', content: 'Fixture smart model response.' }); chunk(res, {}, 'stop'); res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
    const initial = host.settings.get();
    const resolved = await host.command('resolve_model_config', { modelId: 'glm-5.2', api: 'openai-completions', baseUrl });
    assert.equal(resolved.matched, true); assert.equal(resolved.model.reasoning, 'high');
    const discovered = await host.command('test_connection', { providerId: initial.provider.providerId, provider: { baseUrl, api: 'openai-completions', keyStorage: 'system' }, apiKey: 'FIXTURE_SMART_KEY' });
    assert.deepEqual(discovered.models, ['glm-5.2']);
    assert.equal(system.values.size, 0, 'Draft discovery must not persist a key or settings');
    const group = { ...initial.modelProviders![0], baseUrl, models: [{ ...resolved.model, overrides: { reasoning: 'disabled', autoCompact: false } }] };
    const { id: modelId, name: _, ...parameters } = group.models[0];
    await host.settings.save({ ...initial, modelProviders: [group], provider: { ...initial.provider, ...parameters, baseUrl, model: modelId } }, 'FIXTURE_SMART_KEY');
    const saved = host.settings.get();
    assert.equal(saved.provider.maxTokens, 128000); assert.equal(saved.provider.reasoning, 'high');
    assert.deepEqual(saved.provider.overrides, { reasoning: 'high', autoCompact: false });
    assert(!host.store.get('settings')!.includes('FIXTURE_SMART_KEY'));
    await host.command('send_message', { sessionId: host.snapshot().activeSessionId, requestId: uuid(), message: 'Reply briefly' });
    await until(() => !host.mainBusy());
    assert.equal(host.run?.status, 'completed', host.run?.error);
    assert.equal(received.model, 'glm-5.2'); assert.equal(received.max_completion_tokens, 128000); assert.equal(received.max_tokens, undefined);
    assert.equal(received.reasoning_effort, 'high'); assert.equal(received.enable_thinking, true);
    await assert.rejects(host.settings.save({ ...saved, provider: { ...saved.provider, overrides: { apiKey: 'forbidden' } } }), /overrides/);
  } finally { host.close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('real Host and Pi requests route identical endpoint/model groups to their own credentials', async () => {
  const root = directory(),
    system = secrets();
  const host = new Host(root, resources, 'test', native, new Credentials(root, system.store));
  const seen: string[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    assert.equal(JSON.parse(body).model, 'same-model');
    seen.push(String(req.headers.authorization));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    chunk(res, { role: 'assistant', content: 'Fixture response from the selected group.' });
    chunk(res, {}, 'stop');
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const service = { id: uuid(), name: 'Shared gateway', source: 'manual' as const };
    const baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
    const groups = ['Primary', 'Backup'].map((name) => ({
      id: uuid(),
      name,
      service,
      enabled: true,
      hasApiKey: false,
      baseUrl,
      keyStorage: 'system' as const,
      api: 'openai-completions' as const,
      models: [{ id: 'same-model', autoCompact: false }],
    }));
    const initial = host.settings.get();
    await host.settings.save(
      {
        ...initial,
        modelProviders: groups,
        provider: {
          ...initial.provider,
          providerId: groups[0].id,
          baseUrl,
          model: 'same-model',
          autoCompact: false,
        },
      },
      undefined,
      undefined,
      { [groups[0].id]: 'FIXTURE_PRIMARY_KEY', [groups[1].id]: 'FIXTURE_BACKUP_KEY' },
    );
    const send = async () => {
      await host.command('send_message', {
        sessionId: host.snapshot().activeSessionId,
        requestId: uuid(),
        message: 'Reply briefly',
      });
      await until(() => !host.mainBusy());
      assert.equal(host.run?.status, 'completed', host.run?.error);
    };
    await send();
    const saved = host.settings.get();
    await host.settings.save({
      ...saved,
      provider: { ...saved.provider, providerId: groups[1].id },
      modelProviders: saved.modelProviders!.map((group) => ({
        ...group,
        service: { ...service, name: 'Renamed gateway' },
      })),
    });
    await send();
    assert.deepEqual(seen, ['Bearer FIXTURE_PRIMARY_KEY', 'Bearer FIXTURE_BACKUP_KEY']);
    assert.equal(host.settings.get().provider.providerName, 'Renamed gateway · Backup');
    assert(!JSON.stringify(host.snapshot()).includes('FIXTURE_PRIMARY_KEY'));
    assert(!JSON.stringify(host.snapshot()).includes('FIXTURE_BACKUP_KEY'));
  } finally {
    host.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await new Promise((done) => setTimeout(done, 100));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('provider groups retain independent credential routes across renaming and remove only their own key', async () => {
  const root = directory(),
    system = secrets();
  const store = new Store(root),
    credentials = new Credentials(root, system.store),
    settings = new SettingsStore(store, credentials);
  try {
    const initial = settings.get();
    const service = { id: uuid(), name: 'One service', source: 'manual' as const };
    const groups = ['Primary', 'Backup'].map((name) => ({
      id: uuid(),
      name,
      service,
      enabled: true,
      hasApiKey: false,
      keyStorage: 'system' as const,
      api: 'openai-completions' as const,
      baseUrl: 'https://same-provider.example/v1',
      models: [{ id: 'same-model' }],
    }));
    const active = {
      ...initial.provider,
      providerId: groups[0].id,
      model: 'same-model',
      baseUrl: groups[0].baseUrl,
    };
    await settings.save(
      { ...initial, provider: active, modelProviders: groups },
      undefined,
      undefined,
      { [groups[0].id]: 'PRIMARY_GROUP_SECRET', [groups[1].id]: 'BACKUP_GROUP_SECRET' },
    );
    const saved = settings.get();
    assert.equal(providerServices(saved.modelProviders!).length, 1);
    assert.equal(providerServices(saved.modelProviders!)[0].modelCount, 1);
    const fresh = new Credentials(root, system.store);
    assert.equal(await fresh.load(saved.provider), 'PRIMARY_GROUP_SECRET');
    assert.equal(
      await fresh.load({ ...saved.provider, providerId: groups[1].id }),
      'BACKUP_GROUP_SECRET',
    );
    await settings.save({
      ...saved,
      modelProviders: saved.modelProviders!.map((group) => ({
        ...group,
        service: { ...service, name: 'Renamed service' },
      })),
    });
    const renamed = settings.get();
    assert.equal(renamed.provider.providerId, groups[0].id);
    assert.equal(renamed.provider.providerName, 'Renamed service · Primary');
    assert.equal(system.values.size, 2, 'Renaming cannot create or migrate credential slots');
    assert.equal(await credentials.load(renamed.provider), 'PRIMARY_GROUP_SECRET');
    const canonicalAlias = { ...renamed.provider, baseUrl: 'https://SAME-PROVIDER.example:443/v1' };
    await settings.save({ ...renamed, provider: canonicalAlias }, undefined, undefined, {
      [groups[0].id]: 'PRIMARY_REPLACEMENT_SECRET',
    });
    assert.equal(
      await new Credentials(root, system.store).load(canonicalAlias),
      'PRIMARY_REPLACEMENT_SECRET',
      'Equivalent endpoint edits cannot delete the replacement key',
    );
    await assert.rejects(
      settings.save({
        ...renamed,
        modelProviders: renamed.modelProviders!.map((group, index) =>
          index ? { ...group, service: { ...service, name: 'Conflicting name' } } : group,
        ),
      }),
      /share its name/,
    );
    await settings.save({ ...renamed, modelProviders: [renamed.modelProviders![0]] });
    assert.equal(await credentials.load(settings.get().provider), 'PRIMARY_REPLACEMENT_SECRET');
    await assert.rejects(
      credentials.load({ ...renamed.provider, providerId: groups[1].id }),
      /Configure your API key/,
    );
    assert.equal(system.values.size, 1);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('legacy imported account connections migrate into one provider without reading or rebinding credentials', () => {
  const root = directory(),
    system = secrets();
  const store = new Store(root),
    settings = new SettingsStore(store, new Credentials(root, system.store));
  try {
    const initial = settings.get();
    const groups = ['Alpha', 'Beta'].map((name) => ({
      id: uuid(),
      name: 'DLOWAPI · ' + name,
      enabled: true,
      hasApiKey: true,
      keyStorage: 'system',
      api: 'openai-completions',
      baseUrl: 'https://www.dlowapi.me/v1',
      models: [{ id: 'same-model' }],
    }));
    store.set(
      'settings',
      JSON.stringify({
        ...initial,
        provider: { ...initial.provider, providerId: groups[0].id, model: 'same-model' },
        modelProviders: groups,
      }),
    );
    store.set('newapi-managed-account', 'a'.repeat(64));
    store.set('newapi-managed-providers', JSON.stringify(groups.map((group) => group.id)));
    const migrated = settings.get();
    assert.deepEqual(
      migrated.modelProviders!.map((group) => group.id),
      groups.map((group) => group.id),
    );
    assert.equal(providerServices(migrated.modelProviders!).length, 1);
    assert.deepEqual(
      migrated.modelProviders!.map((group) => group.name),
      ['Alpha', 'Beta'],
    );
    assert.equal(migrated.provider.groupName, 'Alpha');
    assert.equal(system.reads(), 0, 'Catalogue migration must not open the keychain');
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
function directory() {
  return mkdtempSync(join(tmpdir(), 'dlow-electron-test-'));
}
function secrets(deny = false) {
  let reads = 0;
  const values = new Map<string, string>();
  const store: SecretStore = {
    async read(user) {
      reads++;
      if (deny) throw new Error('Denied fixture');
      return values.get(user) ?? null;
    },
    async save(user, value) {
      values.set(user, value);
    },
    async remove(user) {
      values.delete(user);
    },
  };
  return { store, values, reads: () => reads };
}
const native: NativeActions = {
  async choose() {
    return [];
  },
  async openPath() {},
  async savePath() {
    return null;
  },
  async dispatch() {
    throw new Error('No native actions in host unit tests');
  },
};
async function until(predicate: () => boolean, timeout = 20000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Timed out waiting for observable behavior');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('update network requests leave host commands usable and installation admission backs up data and recovers', async () => {
  const root = directory();
  let releaseDownload!: () => void;
  let downloadStarted = false;
  const host = new Host(
    root,
    resources,
    '0.4.0',
    {
      ...native,
      async dispatch(name) {
        if (name === 'download_update') {
          downloadStarted = true;
          await new Promise<void>((resolve) => {
            releaseDownload = resolve;
          });
          return { phase: 'ready' };
        }
        if (name === 'get_update_status') return { phase: 'downloading' };
        throw new Error('Unexpected native action');
      },
    },
    new Credentials(root, secrets().store),
  );
  try {
    const download = host.command('download_update');
    await until(() => downloadStarted);
    // This must finish while the network request is still deliberately held.
    const reminder = await Promise.race([
      host.command('create_reminder', {
        title: '下载期间保存',
        dueAt: Date.now() + 60000,
        operationId: uuid(),
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Download blocked the host')), 1000),
      ),
    ]);
    assert.equal(reminder.title, '下载期间保存');
    releaseDownload();
    await download;
    host.pendingChanges = 1;
    await assert.rejects(host.prepareUpdateInstall(), /Save your settings/);
    assert.equal(host.updating, false);
    host.pendingChanges = 0;
    host.run = { id: uuid(), sessionId: host.store.get('activeSessionId')!, status: 'running' };
    await assert.rejects(host.prepareUpdateInstall(), /current task/);
    host.run = null;
    const backupMethod = host.store.backup;
    host.store.backup = () => { throw new Error('disk full'); };
    await assert.rejects(host.prepareUpdateInstall(), /Cannot create the update backup/);
    assert.equal(host.updating, false);
    host.store.backup = backupMethod;
    await host.prepareUpdateInstall();
    assert.equal(host.updating, true);
    const backups = readdirSync(root).filter((file) => file.startsWith('before-update-'));
    assert.equal(backups.length, 1);
    const backup = new DatabaseSync(join(root, backups[0]));
    assert.equal(backup.prepare('SELECT title FROM reminders').get()!.title, '下载期间保存');
    backup.close();
    await assert.rejects(host.command('check_update'), /restarting/);
    assert.equal((await host.command('get_update_status')).phase, 'downloading');
    host.cancelUpdateInstall();
    await host.command('create_reminder', {
      title: '失败后仍可保存',
      dueAt: Date.now() + 60000,
      operationId: uuid(),
    });
  } finally {
    releaseDownload?.();
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('future SQLite schema is rejected without changing data or its version', () => {
  const root = directory();
  try {
    const path = join(root, 'companion.sqlite');
    const db = new DatabaseSync(path);
    db.exec(
      "CREATE TABLE retained(value TEXT); INSERT INTO retained VALUES('keep'); PRAGMA user_version=99;",
    );
    db.close();
    assert.throws(() => new Store(root), /newer application/);
    const check = new DatabaseSync(path);
    assert.equal(check.prepare('PRAGMA user_version').get()!.user_version, 99);
    assert.equal(check.prepare('SELECT value FROM retained').get()!.value, 'keep');
    check.close();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('legacy schema and workspace permissions migrate with a WAL-inclusive backup', () => {
  const root = directory();
  try {
    const db = new DatabaseSync(join(root, 'companion.sqlite'));
    db.exec(
      "CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE TABLE sessions(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at INTEGER NOT NULL);INSERT INTO settings VALUES('retained','中文记录');PRAGMA user_version=1;",
    );
    const legacySessions = [uuid(), uuid()];
    legacySessions.forEach((sid, index) => {
      db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sid, `Legacy ${index}`, index + 1);
      db.prepare('INSERT INTO settings VALUES(?,?)').run(
        `workspace:${sid}`,
        JSON.stringify({ root, name: 'Legacy project', commands: index === 0 }),
      );
    });
    db.close();
    const store = new Store(root);
    assert.equal(store.get('retained'), '中文记录');
    assert.equal(readdirSync(root).filter((p) => p.startsWith('before-schema-')).length, 1);
    assert.equal(store.workspaces().length, 1);
    for (const sid of legacySessions)
      assert.equal(
        store.workspace(sid)!.commands,
        false,
        'Conflicting old permissions must migrate with commands disabled',
      );
    const migrationBackup = new DatabaseSync(store.get('electron_migration_backup')!);
    assert.equal(migrationBackup.prepare('PRAGMA user_version').get()!.user_version, 1);
    assert.equal(
      migrationBackup
        .prepare("SELECT value FROM settings WHERE key='electron_migration_backup'")
        .get(),
      undefined,
    );
    migrationBackup.close();
    store.set('wal-fixture', 'committed WAL');
    const backup = join(root, 'verified.sqlite');
    store.backup(backup);
    const b = new DatabaseSync(backup);
    assert.equal(
      b.prepare("SELECT value FROM settings WHERE key='wal-fixture'").get()!.value,
      'committed WAL',
    );
    b.close();
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('drafts, project bindings, archive and deletion preserve project files and unrelated drafts', () => {
  const root = directory(),
    project = directory();
  const store = new Store(root);
  try {
    writeFileSync(join(project, 'retained.txt'), 'project original');
    const w = store.registerWorkspace(project, 'Project');
    const draft = store.beginDraft(w.id);
    assert.equal(store.beginDraft(w.id), draft);
    assert.equal(store.one('SELECT count(*) AS n FROM sessions')!.n, 0);
    store.materialize(draft);
    store.materialize(draft);
    atomicWrite(
      join(root, 'sessions', `${draft}.json`),
      JSON.stringify({ title: 'Original', messages: [], createdAt: 1, updatedAt: 2 }),
    );
    store.archive(draft, true);
    assert.equal(store.archived()[0].title, 'Original');
    store.archive(draft, false);
    assert.equal(store.workspace(draft)!.id, w.id);
    const vault = new Vault(store);
    const a = vault.create(draft, 'report.txt', 'artifact', Buffer.from('saved'));
    store.deleteSession(draft, (id) => vault.path(id));
    assert.equal(existsSync(join(root, 'sessions', `${draft}.json`)), false);
    assert.equal(existsSync(join(project, 'retained.txt')), true);
    assert.throws(() => vault.get(a.id));
    store.removeWorkspace(w.id);
    assert.equal(readFileSync(join(project, 'retained.txt'), 'utf8'), 'project original');
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('reminders are idempotent after due time and delivered once for each revision across restart', () => {
  const root = directory();
  let store = new Store(root);
  try {
    const r = store.createReminder('真实提醒', 2000, 'operation', 1000);
    assert.equal(store.createReminder('真实提醒', 2000, 'operation', 3000).id, r.id);
    assert.equal(store.claimDue(3000).length, 1);
    assert.equal(store.claimDue(4000).length, 0);
    assert.throws(() => store.updateReminder(r.id, 2, 'complete', 4000), /changed/);
    store.updateReminder(r.id, 1, 'snooze', 4000);
    assert.equal(store.claimDue(604001).length, 1);
    store.close();
    store = new Store(root);
    assert.equal(store.claimDue(704001).length, 0);
    assert.throws(() => store.createReminder('past', 1, 'new', 1000), /future/);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('credential hints never read the OS keychain; denied access is cached; local keys survive restart and remain endpoint/provider bound', async () => {
  const root = directory(),
    s = secrets(true);
  try {
    const c = new Credentials(root, s.store);
    assert(c.configured('https://example.org/v1', 'system', true));
    assert.equal(s.reads(), 0);
    const p = { baseUrl: 'https://example.org/v1', model: 'm', hasApiKey: true };
    await assert.rejects(c.load(p));
    await assert.rejects(c.load(p));
    assert.equal(s.reads(), 1);
    await c.save(p.baseUrl, 'local', 'fixture-one', 'one');
    await c.save(p.baseUrl, 'local', 'fixture-two', 'two');
    const restarted = new Credentials(root, s.store);
    assert.equal(
      await restarted.load({ ...p, keyStorage: 'local', providerId: 'one' }),
      'fixture-one',
    );
    assert.equal(
      await restarted.load({ ...p, keyStorage: 'local', providerId: 'two' }),
      'fixture-two',
    );
    assert.notEqual(credentialBinding(p.baseUrl), credentialBinding('https://example.org'));
    assert.equal(credentialBinding(p.baseUrl), credentialBinding(p.baseUrl, 'legacy'));
    assert.notEqual(credentialBinding(p.baseUrl, 'one'), credentialBinding(p.baseUrl, 'two'));
    assert.equal(s.reads(), 1);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('settings whitelist metadata, preserve access mode and reject endpoint credential confusion', async () => {
  const root = directory(),
    store = new Store(root),
    c = new Credentials(root, secrets().store),
    settings = new SettingsStore(store, c);
  try {
    settings.setMode('full');
    const input = settings.get();
    input.accessMode = 'default';
    input.provider.keyStorage = 'local';
    input.modelProviders![0].keyStorage = 'local';
    await settings.save({ ...input, secret: 'must-not-persist' }, 'fixture-key');
    assert.equal(settings.get().accessMode, 'full');
    assert(!store.get('settings')!.includes('fixture-key'));
    assert(!store.get('settings')!.includes('must-not-persist'));
    const changed = settings.get();
    changed.provider.baseUrl = 'https://another.example/v1';
    await settings.save(changed);
    assert.equal(settings.get().provider.hasApiKey, false);
    for (const url of [
      'http://remote.example',
      'https://user:secret@example.org',
      'https://example.org/?key=secret',
    ])
      await assert.rejects(
        settings.save({ ...changed, provider: { ...changed.provider, baseUrl: url } }),
      );
    await assert.rejects(
      settings.save({ ...changed, provider: { ...changed.provider, maxTokens: 99999999 } }),
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('immutable asset copies enforce signatures, session scope, path containment and content integrity', () => {
  const root = directory(),
    store = new Store(root);
  try {
    const vault = new Vault(store),
      session = store.beginDraft(),
      second = store.beginDraft(store.registerWorkspace(root, 'Project').id);
    const a = vault.create(session, 'report.txt', 'artifact', Buffer.from('real bytes'), 'once');
    assert.equal(
      vault.create(session, 'different.txt', 'artifact', Buffer.from('retry'), 'once').id,
      a.id,
    );
    assert.throws(() => vault.read(a.id, second), /current conversation/);
    assert.throws(
      () => vault.create(second, 'report.txt', 'artifact', Buffer.from('x'), 'once'),
      /another conversation/,
    );
    for (const name of ['../escape.txt', 'CON.txt', 'bad.png'])
      assert.throws(() => vault.create(session, name, 'artifact', Buffer.from('invalid')));
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    const generated = vault.create(session, 'canvas.gif', 'artifact', gif);
    assert.equal(vault.read(generated.id, session).asset.extension, 'gif');
    assert.throws(
      () => vault.create(session, 'attachment.gif', 'attachment', gif),
      /Unsupported file type/,
    );
    assert.throws(
      () => vault.create(session, 'bad.gif', 'artifact', Buffer.from('not a gif')),
      /Invalid GIF/,
    );
    writeFileSync(vault.path(a.id), 'changed');
    assert.throws(() => vault.read(a.id, session), /changed/);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('permissions reject forged runs, revoke waiting approvals and prohibit late approval after cancellation', async () => {
  const root = directory(),
    host = new Host(root, resources, 'test', native, new Credentials(root, secrets().store));
  try {
    const session = host.store.get('activeSessionId')!;
    host.run = { id: uuid(), sessionId: session, status: 'running' };
    const request = {
      runId: host.run.id,
      sessionId: session,
      name: 'request_approval',
      operationId: uuid(),
      args: { capability: 'browser', origin: 'https://example.org', access: 'action' },
    };
    await assert.rejects(host.tool({ ...request, runId: uuid() }), /another task/);
    await assert.rejects(host.command('cancel_run', { runId: uuid(), sessionId: session }), /matching active session/);
    await assert.rejects(host.command('cancel_run', { runId: host.run.id, sessionId: uuid() }), /matching active session/);
    const pending = host.tool(request);
    await until(() => host.snapshot().approvals.length === 1);
    const aid = host.snapshot().approvals[0].id;
    host.endPermissions(host.run.id);
    await assert.rejects(pending, /authorized/);
    await assert.rejects(host.command('resolve_approval', { id: aid, allow: true }), /expired/);
    await assert.rejects(
      host.tool({
        ...request,
        name: 'create_reminder',
        args: { title: 'forbidden', delay_seconds: 1 },
      }),
      /authorized/,
    );
    assert.equal(host.store.reminders().length, 0);
  } finally {
    host.run = null;
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('full access pre-authorizes enabled browser tools and reverting restores approval requests', async () => {
  const root = directory(),
    host = new Host(root, resources, 'test', native, new Credentials(root, secrets().store));
  try {
    await host.command('set_access_mode', { mode: 'full' });
    const startRun = () => {
      host.run = { id: uuid(), sessionId: host.store.get('activeSessionId')!, status: 'running' };
      return {
        runId: host.run.id,
        sessionId: host.run.sessionId,
        name: 'request_approval',
        operationId: uuid(),
      };
    };
    const request = startRun();
    for (const access of ['read', 'write', 'action']) {
      assert.deepEqual(
        await host.tool({
          ...request,
          args: { capability: 'browser', origin: 'https://example.org', access },
        }),
        { allowed: true },
      );
      assert.equal(host.snapshot().approvals.length, 0);
    }
    const args = { capability: 'browser', origin: 'https://example.org', access: 'read' };
    await assert.rejects(host.tool({ ...request, runId: uuid(), args }), /another task/);
    await assert.rejects(
      host.tool({ ...request, args: { ...args, origin: 'file:///tmp' } }),
      /HTTP/,
    );
    await assert.rejects(
      host.tool({ ...request, args: { ...args, origin: 'https://example.org/path' } }),
      /HTTP/,
    );
    await assert.rejects(host.tool({ ...request, args: { ...args, capability: 'computer' } }));
    host.endPermissions(request.runId);
    await assert.rejects(host.tool({ ...request, args }), /authorized/);
    host.run = null;
    const settings = host.settings.get();
    settings.capabilities.browser = false;
    await host.command('save_settings', { settings });
    const disabledRequest = startRun();
    await assert.rejects(host.tool({ ...disabledRequest, args }), /Enable the browser capability/);
    host.endPermissions(disabledRequest.runId);
    host.run = null;
    settings.capabilities.browser = true;
    await host.command('save_settings', { settings });
    await host.command('set_access_mode', { mode: 'default' });
    const defaultRequest = startRun();
    const pending = host.tool({ ...defaultRequest, args });
    await until(() => host.snapshot().approvals.length === 1);
    await host.command('resolve_approval', { id: host.snapshot().approvals[0].id, allow: false });
    await assert.rejects(pending, /denied/);
    await assert.rejects(host.tool({ ...defaultRequest, args }), /denied/);
  } finally {
    host.run = null;
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('Computer Use prompts natively before execution, once per task, and cancels stale prompts', async () => {
  const root = directory();
  const prompts: { resolve: (allow: boolean) => void; signal: AbortSignal }[] = [];
  const host = new Host(root, resources, 'test', {
    ...native,
    confirmComputer(language, signal) {
      assert.equal(language, 'zh');
      return new Promise(resolve => prompts.push({ resolve, signal }));
    },
  }, new Credentials(root, secrets().store));
  const start = () => {
    const runId = uuid(), sessionId = host.store.get('activeSessionId')!;
    host.run = { id: runId, sessionId, status: 'running' };
    return { runId, sessionId, name: 'computer_execute', args: { tool: 'js', arguments: { code: 'await cua.getState()' } } };
  };
  const calls: string[] = [];
  host.computer.request = async name => { calls.push(name); };
  try {
    const settings = host.settings.get();
    settings.accessMode = 'full';
    settings.capabilities.computer = true;
    settings.provider.vision = true;
    await host.settings.save(settings);
    const first = start();
    await host.tool({ ...first, name: 'computer_describe', args: {} });
    assert.equal(prompts.length, 0);
    const a = host.tool(first), b = host.tool(first);
    assert.equal(prompts.length, 1);
    assert.deepEqual(calls, ['describe']);
    prompts[0].resolve(true);
    await Promise.all([a, b]);
    await host.tool(first);
    assert.equal(prompts.length, 1);
    assert.deepEqual(calls, ['describe', 'execute', 'execute', 'execute']);
    host.endPermissions(first.runId);
    const second = start();
    const denied = host.tool(second);
    prompts[1].resolve(false);
    await assert.rejects(denied, /denied/);
    await assert.rejects(host.tool(second), /denied/);
    assert.equal(prompts.length, 2);
    host.endPermissions(second.runId);
    const third = start();
    const cancelled = host.tool(third);
    host.endPermissions(third.runId);
    assert(prompts[2].signal.aborted);
    prompts[2].resolve(true);
    await assert.rejects(cancelled, /authorized/);
    assert.equal(calls.length, 4);
  } finally {
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('capability approvals are scoped and computer inputs remain bounded', async () => {
  const root = directory(),
    host = new Host(root, resources, 'test', native, new Credentials(root, secrets().store));
  try {
    host.run = { id: uuid(), sessionId: host.store.get('activeSessionId')!, status: 'running' };
    const r = {
      runId: host.run.id,
      sessionId: host.run.sessionId,
      name: 'request_approval',
      operationId: uuid(),
      args: { capability: 'browser', origin: 'https://example.org', access: 'read' },
    };
    const pending = host.tool(r);
    await until(() => host.snapshot().approvals.length === 1);
    await host.command('resolve_approval', { id: host.snapshot().approvals[0].id, allow: true });
    assert.deepEqual(await pending, { allowed: true });
    assert.deepEqual(await host.tool(r), { allowed: true });
    await assert.rejects(
      host.tool({ ...r, args: { ...r.args, origin: 'https://example.org/path' } }),
    );
    for (const input of [
      { tool: 'shell', arguments: {} },
      { tool: 'js', arguments: { env: {} } },
      { tool: 'js_reset', arguments: { code: 'x' } },
      { tool: 'js', arguments: { timeout_ms: 60001 } },
    ])
      assert.throws(() => validateComputer(input));
    validateComputer({
      tool: 'js',
      arguments: { code: 'await cua.getState()', timeout_ms: 60000 },
    });
  } finally {
    host.run = null;
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('worker starts the real bundled Pi runtime with a restricted environment and reaps its private process tree', async () => {
  const root = directory(),
    worker = new Worker(resources, root);
  try {
    const result = await worker.request('ping');
    assert.equal(result.protocolVersion, 1);
    const pid = worker.child!.pid!;
    assert(
      !Object.keys(workerEnvironment(resources)).some((k) => /API_KEY|TOKEN|NODE_OPTIONS/i.test(k)),
    );
    worker.stop();
    await until(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    });
    const second = await worker.request('ping');
    assert.equal(second.protocolVersion, 1);
    assert.notEqual(worker.child!.pid, pid);
  } finally {
    worker.stop();
    await new Promise((r) => setTimeout(r, 100));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('imported skills use snapshots and preserve mode, removal and refreshed content across host restart', async () => {
  const root = directory(),
    source = directory(),
    fixture = secrets();
  let host = new Host(root, resources, 'test', native, new Credentials(root, fixture.store));
  try {
    const original =
      '---\nname: electron-migration-fixture\ndescription: Verify imported skill persistence\n---\nOriginal instructions.\n';
    writeFileSync(join(source, 'SKILL.md'), original);
    const skill = await host.skills.import(source, 'folder');
    const action = (name: string, mode?: string) =>
      host.command('skill_action', { id: skill.id, action: name, mode });
    assert.equal(skill.mode, 'manual');
    writeFileSync(join(source, 'SKILL.md'), 'Changed external source');
    assert.equal((await action('content')).text, original);
    await action('mode', 'off');
    assert(!host.skills.bindings(host.settings.get(), null).some((s) => s.id === skill.id));
    await action('mode', 'manual');
    await action('remove');
    assert(!host.skills.bindings(host.settings.get(), null).some((s) => s.id === skill.id));
    await action('restore');
    const editor = host.skills.records().find((s) => s.id === skill.id)!.editor!;
    writeFileSync(
      join(editor, 'SKILL.md'),
      original.replace('Original instructions.', 'Refreshed instructions.'),
    );
    assert((await action('content')).text.includes('Original instructions.'));
    await action('refresh');
    assert((await action('content')).text.includes('Refreshed instructions.'));
    host.close();
    await new Promise((r) => setTimeout(r, 100));
    host = new Host(root, resources, 'test', native, new Credentials(root, fixture.store));
    assert.equal(host.skills.catalog().find((s) => s.id === skill.id)!.mode, 'manual');
    assert((await action('content')).text.includes('Refreshed instructions.'));
  } finally {
    host.close();
    await new Promise((r) => setTimeout(r, 100));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(source, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('real host-to-Pi-to-provider conversation creates one durable reminder, deduplicates concurrent sends and restores history', async () => {
  const root = directory();
  const fixture = secrets();
  let host = new Host(root, resources, 'test', native, new Credentials(root, fixture.store));
  let calls = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    calls++;
    const request = JSON.parse(body);
    assert.equal(req.headers.authorization, 'Bearer fixture-provider-key');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (!request.messages.some((m: any) => m.role === 'tool')) {
      chunk(res, {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'fixture-reminder',
            type: 'function',
            function: {
              name: 'create_reminder',
              arguments: JSON.stringify({ title: '持久提醒', delay_seconds: 600 }),
            },
          },
        ],
      });
      chunk(res, {}, 'tool_calls');
    } else {
      chunk(res, { role: 'assistant', content: 'Reminder saved.' });
      chunk(res, {}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const settings = host.settings.get();
    settings.provider.baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
    settings.provider.model = 'fixture-model';
    settings.provider.keyStorage = 'local';
    await host.command('save_settings', { settings, apiKey: 'fixture-provider-key' });
    const sessionId = host.store.get('activeSessionId')!,
      requestId = uuid();
    const args = { sessionId, requestId, message: 'Set a reminder' };
    const results = await Promise.allSettled([
      host.command('send_message', args),
      host.command('send_message', args),
    ]);
    for (const r of results) if (r.status === 'rejected') throw r.reason;
    const [first, retry] = results.map((r) => (r as PromiseFulfilledResult<any>).value);
    assert.equal(first.id, retry.id);
    await until(() => !host.mainBusy());
    assert.equal(host.run!.status, 'completed', host.run!.error);
    assert.equal(calls, 2);
    assert.equal(host.store.reminders().length, 1);
    const snapshot = host.snapshot();
    assert(
      snapshot.sessions.some((s) => s.messages.some((m) => m.text.includes('Reminder saved.'))),
    );
    const toolMessages = snapshot.sessions
      .find((s) => s.id === sessionId)!
      .messages.filter((m) => m.role === 'tool');
    assert.equal(toolMessages.length, 1, 'Tool start and result must resolve to one durable row');
    assert.equal(toolMessages[0].tool?.name, 'create_reminder');
    assert.equal(toolMessages[0].tool?.status, 'completed');
    assert.equal(typeof toolMessages[0].tool?.startedAt, 'number');
    assert.equal(typeof toolMessages[0].tool?.completedAt, 'number');
    assert(toolMessages[0].tool!.completedAt! - toolMessages[0].tool!.startedAt! >= 0);
    assert(!JSON.stringify(snapshot).includes('fixture-provider-key'));
    await host.command('send_message', args);
    assert.equal(calls, 2);
    const foreign = {
      ...args,
      sessionId: host.store.beginDraft(host.store.registerWorkspace(root, 'Other').id),
    };
    await assert.rejects(host.command('send_message', foreign), /another conversation/);
    host.close();
    await new Promise((r) => setTimeout(r, 100));
    host = new Host(root, resources, 'test', native, new Credentials(root, fixture.store));
    assert.equal(host.store.reminders().length, 1);
    assert.deepEqual(
      host
        .snapshot()
        .sessions.find((s) => s.id === sessionId)!
        .messages.find((m) => m.role === 'tool')?.tool,
      toolMessages[0].tool,
      'Execution metadata must survive a real host restart',
    );
    assert(
      host
        .snapshot()
        .sessions.some(
          (s) => s.id === sessionId && s.messages.some((m) => m.text.includes('Reminder saved.')),
        ),
    );
    assert.equal((await host.command('send_message', args)).status, 'completed');
    assert.equal(calls, 2, 'A completed request must remain deduplicated after host restart');
  } finally {
    host.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise((r) => setTimeout(r, 100));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
test('account view reports actual wallet and subscription snapshots without inventing missing usage', () => {
  const view = accountView(
    'https://example.org',
    { id: 9, quota: 1000, used_quota: 200 },
    {
      plans: [{ id: 4, title: 'Owned plan', quota_reset_period: 'never' }],
      subscriptions: [
        {
          subscription: {
            id: 5,
            plan_id: 4,
            amount_total: 2000,
            amount_used: 500,
            status: 'active',
          },
        },
      ],
    },
    { quota_per_unit: 100, quota_display_type: 'USD' },
  );
  assert.equal(view.wallet!.remainingQuota, 1000);
  assert.equal(view.subscriptions[0].remainingPercent, 75);
  assert.equal(view.display.symbol, '$');
  assert.equal(view.subscriptions[0].nextResetAt, null);
});
function chunk(res: ServerResponse, delta: unknown, finish: string | null = null) {
  res.write(
    `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1700000000, model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
  );
}

test('browser downloads verify stored bytes, honor run scope and never overwrite a duplicate name', async () => {
  const root = directory();
  const host = new Host(root, resources, 'test', native, new Credentials(root, secrets().store));
  try {
    const sessionId = host.store.get('activeSessionId')!, runId = uuid();
    host.run = { id: runId, sessionId, status: 'running' };
    const save = (body: string, operationId = uuid(), name = 'report.csv', run = runId) =>
      host.tool({ name: 'browser_download', sessionId, runId: run, operationId,
        args: { name, dataBase64: Buffer.from(body).toString('base64') } });
    const operation = uuid();
    const original = await save('row,total\n71,42', operation);
    const next = await save('row,total\n72,98765');
    assert.equal(original.evidence, 'downloaded');
    assert.match(next.sha256, /^[0-9a-f]{64}$/);
    assert.notEqual(original.assetId, next.assetId);
    assert.equal(readFileSync(host.vault.path(original.assetId), 'utf8'), 'row,total\n71,42');
    assert.equal(readFileSync(host.vault.path(next.assetId), 'utf8'), 'row,total\n72,98765');
    await assert.rejects(save('modified', operation), /verification/);
    await assert.rejects(save('x', uuid(), 'bad.exe'), /supported documents/);
    await assert.rejects(save('x', uuid(), '../bad.csv'), /plain file/);
    await assert.rejects(save('x', uuid(), 'report.csv', uuid()), /another task/);
    host.endPermissions(runId);
    await assert.rejects(save('x'), /No active task/);
  } finally {
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('synchronous quit cannot query browser session ownership after SQLite closes', async () => {
  const root = directory();
  let host: Host;
  const quitting: NativeActions = {
    ...native,
    browser: { sync() {} } as NonNullable<NativeActions['browser']>,
    async dispatch(name) {
      if (name === 'quit_app') host.close();
    },
  };
  host = new Host(root, resources, 'test', quitting, new Credentials(root, secrets().store));
  try {
    await host.command('quit_app');
    assert.doesNotThrow(() => host.changed());
  } finally {
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('snapshots isolate damaged history, refresh changed files and recover partial messages on exit', () => {
  const root = directory();
  const host = new Host(root, resources, 'test', native, new Credentials(root, secrets().store));
  try {
    const session = host.store.get('activeSessionId')!;
    host.store.materialize(session);
    const damaged = host.store.beginDraft();
    host.store.materialize(damaged);
    const path = join(root, 'sessions', session + '.jsonl');
    const broken = join(root, 'sessions', damaged + '.jsonl');
    const header = (id: string) => JSON.stringify({ type: 'session', version: 3, id, timestamp: new Date().toISOString() }) + '\n';
    const content = (text: string) => header(session) + JSON.stringify({
      type: 'custom', id: 'checkpoint', customType: 'dlow:state', data: {
        title: 'Still available',
        messages: [
          { id: uuid(), role: 'assistant', text, status: 'streaming' },
          { id: uuid(), role: 'tool', text: '', tool: { name: 'read', status: 'running' } },
        ],
      },
    }) + '\n';
    writeFileSync(path, content('Initial'));
    writeFileSync(broken, header(damaged) + '{"unfinished":');
    const before = readFileSync(broken, 'utf8');
    host.run = { id: uuid(), sessionId: session, status: 'running' };
    const get = (id = session) => host.snapshot().sessions.find(s => s.id === id)!;
    assert.equal(get(damaged).historyUnavailable, true);
    assert.throws(() => host.store.document(damaged), /damaged/);
    assert.equal(readFileSync(broken, 'utf8'), before);
    assert.equal(get().messages[0].status, 'streaming');
    assert.equal(get().messages[1].tool?.status, 'running');
    writeFileSync(path, content('Updated reply'));
    assert.equal(get().messages[0].text, 'Updated reply');
    host.run = null;
    assert.equal(get().messages[0].status, 'failed');
    assert.equal(get().messages[1].tool?.status, 'interrupted');
    writeFileSync(broken, header(damaged));
    assert.equal(get(damaged).historyUnavailable, undefined);
  } finally {
    host.run = null;
    host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('pinned Pi and the desktop host run the same failing test, two edits and successful retest', async () => {
  const root = directory();
  const host = new Host(join(root, 'data'), resources, 'test', native, new Credentials(join(root, 'data'), secrets().store));
  const shell = process.platform === 'win32' ? 'powershell' : 'bash';
  const prompt = 'Fix the pricing test in both modules. Verify the result.';
  const check = "import {test} from 'node:test';\nimport assert from 'node:assert/strict';\n" +
    "import {sum} from './math.mjs';\nimport {price} from './price.mjs';\n" +
    "test('sum', () => assert.equal(sum(3,2),5));\ntest('price', () => assert.equal(price(3,2),6));\n";
  const verify = { name: shell, args: { command: 'node --test check.mjs', timeout: 10 } };
  const steps = [
    { name: 'find', args: { pattern: '*.mjs', path: '.' } },
    { name: 'grep', args: { pattern: 'export const', path: '.' } },
    { name: 'read', args: { path: 'math.mjs' } },
    { name: 'read', args: { path: 'price.mjs' } },
    { name: 'write', args: { path: 'check.mjs', content: check } },
    verify,
    { name: 'edit', args: { path: 'math.mjs', edits: [{ oldText: 'x-y', newText: 'x+y' }] } },
    { name: 'edit', args: { path: 'price.mjs', edits: [{ oldText: 'x+y', newText: 'x*y' }] } },
    verify,
  ];
  const seen: any[][] = [[], []];
  let mode = 0;
  // Deterministic provider only. Tool results, shell exit codes and files come from each real runtime.
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const part of req) text += part;
    const body = JSON.parse(text);
    const index = seen[mode].length;
    seen[mode].push(body);
    const step = steps[index];
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (step) {
      chunk(res, { role: 'assistant', tool_calls: [{ index: 0, type: 'function', id: 'call_' + index,
        function: { name: step.name, arguments: JSON.stringify(step.args) } }] });
    } else chunk(res, { role: 'assistant', content: 'End of controlled run.' });
    chunk(res, {}, step ? 'tool_calls' : 'stop');
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  try {
    const baseUrl = 'http://127.0.0.1:' + (server.address() as any).port + '/v1';
    const projects = ['reference', 'desktop'].map(name => {
      const dir = join(root, name);
      mkdirSync(dir);
      writeFileSync(join(dir, 'math.mjs'), 'export const sum=(x,y)=>x-y;\n');
      writeFileSync(join(dir, 'price.mjs'), 'export const price=(x,y)=>x+y;\n');
      return dir;
    });
    const agentDir = join(root, 'reference-agent');
    mkdirSync(agentDir);
    const { stdout } = await promisify(execFile)(join(resources, process.platform === 'win32' ? 'node.exe' : 'node'),
      [resolve('tests/fixtures/pi-coding-reference.mjs'), resources, projects[0], agentDir, baseUrl, prompt],
      { cwd: projects[0], timeout: 30000, env: { ...workerEnvironment(resources), HOME: agentDir, USERPROFILE: agentDir } });
    const expected = steps.map((step, i) => [step.name, i === 5]);
    assert.deepEqual(JSON.parse(stdout), expected);
    mode = 1;
    const settings = host.settings.get();
    settings.accessMode = 'default';
    Object.assign(settings.provider, { baseUrl, model: 'fixture-model', api: 'openai-completions',
      configurationMode: 'manual', reasoning: 'high', reasoningLevels: ['high'],
      maxTokens: 4096, maxTokensField: 'max_tokens', contextWindow: 131072 });
    await host.command('save_settings', { settings, apiKey: uuid() });
    const sessionId = host.store.beginDraft(host.store.registerWorkspace(projects[1], 'Coding').id);
    await host.command('configure_workspace', { sessionId, commands: true });
    await host.command('send_message', { sessionId, requestId: uuid(), message: prompt });
    await until(() => !host.mainBusy());
    assert.equal(host.run?.status, 'completed', host.run?.error);
    const rows = host.snapshot().sessions.find(s => s.id === sessionId)!.messages;
    assert.deepEqual(rows.filter(m => m.tool).map(m => [m.tool!.name, m.tool!.status === 'failed']), expected);
    for (const bodies of seen) {
      assert.equal(bodies.length, steps.length + 1);
      for (const body of bodies) {
        assert.equal(body.model, 'fixture-model');
        assert.equal(body.reasoning_effort, 'high');
        assert.equal(body.max_tokens, 4096);
        const user = body.messages.find((m: any) => m.role === 'user');
        const content = Array.isArray(user?.content) ? user.content.map((p: any) => p.text).join('') : user?.content;
        assert.equal(content, prompt);
      }
      const results = bodies.at(-1).messages.filter((m: any) => m.role === 'tool');
      assert.equal(results.length, steps.length);
      assert.match(results[0].content, /math.mjs/);
      assert.match(results[1].content, /price.mjs/);
      assert.match(results[5].content, /fail 2/);
      assert.match(results[8].content, /pass 2/);
    }
    for (const file of ['math.mjs', 'price.mjs', 'check.mjs'])
      assert.equal(readFileSync(join(projects[0], file), 'utf8'), readFileSync(join(projects[1], file), 'utf8'));
  } finally {
    host.close();
    server.closeAllConnections();
    server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('native view geometry does not queue behind a slow action or invalidate chat state', async () => {
  const root = directory();
  const dispatched: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((done) => { release = done; });
  const host = new Host(root, resources, 'test', {
    ...native,
    async dispatch(name, args, owner) {
      dispatched.push(name);
      if (name === 'open_window') await blocked;
      return { owner, args };
    },
  }, new Credentials(root, secrets().store));
  let refreshes = 0;
  host.on('host-changed', () => refreshes++);
  const pending = host.command('open_window', { kind: 'panel' });
  try {
    await until(() => dispatched.length === 1);
    const actions = ['embedded_browser_layout', 'canvas_layout', 'terminal_resize', 'canvas_state', 'embedded_browser_action'];
    const results = Promise.all(actions.map(name => host.command(name, { action: 'state' }, 71)));
    await until(() => dispatched.length === 6, 1500);
    assert.deepEqual(dispatched.slice(1), actions);
    assert((await results).every((r) => r.owner === 71));
    assert.equal(refreshes, 0);
    release();
    await pending;
    assert.equal(refreshes, 1);
  } finally {
    release();
    await pending;
    host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Office projects isolate assets, preserve originals and history, and refuse conflicting saves', async () => {
  const root = directory(),
    project = join(root, 'project');
  mkdirSync(project);
  const destination = join(project, 'copy.pptx');
  const host = new Host(
    root,
    resources,
    'test',
    { ...native, savePath: async () => destination },
    new Credentials(root, secrets().store),
  );
  try {
    const workspace = host.store.registerWorkspace(project, 'Project');
    const sessionId = host.store.beginDraft(workspace.id);
    const source = { workspaceId: workspace.id, path: 'deck.pptx' };
    const call = (action: string, data = {}) =>
      host.command('office_action', { sessionId, source, action, ...data });
    const generate = (title: string) =>
      call('defense', {
        slides: [
          { title, takeaway: 'Finding', points: ['Observation'], notes: 'Sources', sources: [1] },
        ],
        labels: ['paper.docx ¶ 3'],
      });
    const a = await generate('Original'),
      b = await generate('Revision');
    const original = await call('open', { source: { assetId: a.id } });
    const revision = await call('open', { source: { assetId: b.id } });
    const file = join(project, source.path);
    writeFileSync(file, original.bytes);
    const { base } = await call('open');
    assert.equal(base, original.base);
    assert.deepEqual(await call('reference', { base }), { base, unchanged: true });
    writeFileSync(file, revision.bytes);
    const updatedSource = await call('reference', { base });
    assert.equal(updatedSource.base, revision.base);
    assert(Number.isSafeInteger(updatedSource.expanded) && updatedSource.expanded > 0);
    assert.equal(original.expanded, undefined);
    assert.deepEqual(updatedSource.bytes, revision.bytes);
    writeFileSync(file, original.bytes);
    const before = await call('note', { workspaceId: workspace.id });
    const saveNote = () =>
      call('save_note', {
        workspaceId: workspace.id,
        revision: before.revision,
        note: 'A project note',
      });
    await saveNote();
    await assert.rejects(saveNote(), /Note changed/);
    await assert.rejects(call('open', { source: { ...source, path: '../deck.pptx' } }));
    await assert.rejects(call('open', { source: { ...source, workspaceId: uuid() } }));
    const payload = { bytes: revision.bytes, base, head: null, kind: 'manual' };
    const history = await call('checkpoint', payload);
    await assert.rejects(call('checkpoint', payload), /Version changed/);
    assert.deepEqual(readFileSync(file), original.bytes);
    const head = history[0].id;
    assert.deepEqual(Buffer.from(await call('history', { version: head })), revision.bytes);
    await assert.rejects(call('history', { source: { assetId: a.id }, version: head }));
    for (const marker of ['~$deck.pptx', '.~lock.deck.pptx#']) {
      const lock = join(project, marker);
      writeFileSync(lock, 'in use');
      assert.equal((await call('open')).issue, 'busy');
      assert.equal(await call('status', { base }), 'busy');
      await assert.rejects(call('replace', { ...payload, head }), /WPS/);
      assert.deepEqual(readFileSync(file), original.bytes);
      assert.equal(readFileSync(lock, 'utf8'), 'in use');
      rmSync(lock);
      assert.equal(await call('status', { base }), null);
    }
    rmSync(file);
    assert.equal(await call('status', { base }), 'missing');
    assert.deepEqual(Buffer.from((await call('recover')).bytes), revision.bytes);
    writeFileSync(file, 'externally changed');
    await assert.rejects(call('replace', { ...payload, head }), /changed on disk/);
    assert.equal(readFileSync(file, 'utf8'), 'externally changed');
    assert.equal(await call('status', { base }), 'changed');
    rmSync(file);
    assert.equal(await call('export', payload), true);
    assert.deepEqual(readFileSync(destination), revision.bytes);
    await assert.rejects(call('export', payload), /new file name/);
    writeFileSync(file, original.bytes);
    const updated = await call('replace', { ...payload, head });
    assert.equal(updated.base, revision.base);
    assert.deepEqual(readFileSync(file), revision.bytes);
    assert.deepEqual(
      Buffer.from(await call('history', { version: updated.versions[0].id })),
      original.bytes,
    );
    await assert.rejects(call('replace', { ...payload, source: { assetId: a.id } }), /immutable/);
    // A draft survives opening the disk version in a fresh editing session.
    const firstDraft = await call('checkpoint', {
      ...payload,
      base: updated.base,
      head: updated.versions[0].id,
      kind: 'draft',
    });
    let current = await call('checkpoint', {
      ...payload,
      base: updated.base,
      head: firstDraft[0].id,
      kind: 'draft',
      preserveDraft: true,
    });
    assert.equal(current[1].kind, 'manual');
    for (let i = 0; i < 12; i++) {
      current = await call('checkpoint', { ...payload, base: updated.base, head: current[0].id });
    }
    assert.equal(current.filter((v: any) => v.kind === 'manual').length, 10);
    assert.equal(current.filter((v: any) => v.kind === 'original').length, 1);
    assert.equal(current.filter((v: any) => v.kind === 'draft').length, 0);
    host.store.materialize(sessionId);
    const other = host.store.beginDraft(workspace.id);
    await assert.rejects(call('open'), /Conversation changed/);
    assert.equal(
      (await call('note', { sessionId: other, workspaceId: workspace.id })).note,
      'A project note',
    );
    await assert.rejects(
      call('open', { sessionId: other, source: { assetId: a.id } }),
      /unavailable/,
    );
    host.store.removeWorkspace(workspace.id);
    assert.equal(host.store.one('SELECT count(*) AS count FROM office_versions')!.count, 0);
    assert.equal(host.store.get('office-note:' + workspace.id), undefined);
  } finally {
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Office review uses the real Pi transport with an isolated loopback fixture, no tools and no transcript', async () => {
  const root = directory(),
    host = new Host(root, resources, 'test', native, new Credentials(root, secrets().store));
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    requests.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const change = {
      id: requests.length,
      before: 'Sample',
      after: 'Edited sample',
      reason: 'Fixture change',
      sources: [2],
    };
    if (requests.length === 4) {
      res.flushHeaders();
      return;
    }
    const answer =
      requests.length === 3
        ? {
            slides: [
              {
                title: 'Slide',
                takeaway: 'A result',
                points: ['Point'],
                sources: [2],
                notes: 'Note',
              },
            ],
          }
        : { summary: 'Fixture', changes: [change], sources: [1, 2] };
    chunk(res, { role: 'assistant', content: JSON.stringify(answer) });
    chunk(res, {}, 'stop');
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const baseUrl = 'http://127.0.0.1:' + (server.address() as any).port + '/v1';
    const initial = host.settings.get();
    const group = {
      ...initial.modelProviders![0],
      api: 'openai-completions' as const,
      baseUrl,
      models: [{ id: 'fixture-model' }],
    };
    await host.settings.save(
      {
        ...initial,
        modelProviders: [group],
        provider: { ...initial.provider, baseUrl, api: group.api, model: 'fixture-model' },
      },
      'OFFICE_FIXTURE_ONLY',
    );
    const sessionId = host.snapshot().activeSessionId;
    const review = (defense = false, id = uuid()) =>
      host.command('office_action', {
        sessionId,
        action: 'review',
        id,
        input: {
          defense,
          instruction: 'Polish',
          language: 'en',
          format: 'docx',
          passages: [
            { label: '¶ 1', editable: true, text: 'Sample', key: 'not-for-model' },
            { label: 'Sheet1!A1', editable: false, text: 'Sample' },
          ],
        },
      });
    const previews: any[] = [];
    host.on('office-preview', (owner, data) => previews.push({ owner, ...data }));
    const first = await review();
    assert.equal(previews.length, 1);
    assert.deepEqual(previews[0].change, first.changes[0]);
    assert.equal(first.changes[0].after, 'Edited sample');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].tools?.length ?? 0, 0);
    assert(!JSON.stringify(requests).includes('not-for-model'));
    assert(!JSON.stringify(requests).includes('OFFICE_FIXTURE_ONLY'));
    await assert.rejects(review(), /Invalid review data/);
    assert.deepEqual((await review(true))[0].sources, [2]);
    const requestId = uuid();
    const stopped = assert.rejects(review(false, requestId));
    await until(() => requests.length === 4);
    assert(host.busy());
    await host.command('office_action', { sessionId, action: 'cancel', id: requestId });
    await stopped;
    assert.equal(host.store.document(sessionId), null);
    assert(!host.busy());
  } finally {
    host.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('session overview retains workspace and automation associations with a constant query count', () => {
  const root = directory(),
    store = new Store(root);
  try {
    const workspace = store.registerWorkspace(root, 'Lab');
    const assignments = new Map<string, string | null>();
    for (let i = 0; i < 35; i++) {
      const id = store.beginDraft(i % 2 ? workspace.id : null);
      store.materialize(id);
      if (i % 3 === 0) {
        const task = i % 6 === 0 ? null : uuid();
        store.run('INSERT INTO automation_sessions VALUES(?,?)', id, task);
        assignments.set(id, task);
      }
    }
    const current = store.get('activeSessionId');
    const provider = { contextWindow: 64000, maxTokens: 4096 } as any;
    const one = store.one.bind(store),
      all = store.all.bind(store);
    let count = 0;
    store.one = (...args) => {
      count++;
      return one(...args);
    };
    store.all = (...args) => {
      count++;
      return all(...args);
    };
    const sessions = store.sessions(provider);
    assert.equal(sessions[0].id, current);
    assert.equal(sessions.length, 35);
    assert(count < 6);
    for (const session of sessions) {
      assert.deepEqual(session.workspace, store.workspace(session.id));
      assert.equal(session.automationId, assignments.get(session.id));
    }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Word restrictions allow reading marks without granting writeback or export access', async () => {
  const { reviewedWord } = await import('../packages/capabilities/test/review-documents');
  const original = await reviewedWord('protected');
  const root = directory();
  const project = join(root, 'restricted-review');
  mkdirSync(project);
  const file = join(project, 'restricted.docx');
  writeFileSync(file, original);
  const host = new Host(root, resources, 'test', native, new Credentials(root, secrets().store));
  try {
    const workspace = host.store.registerWorkspace(project, 'Research');
    const sessionId = host.store.beginDraft(workspace.id);
    const call = (action: string, data = {}) =>
      host.command('office_action', {
        action,
        sessionId,
        source: { workspaceId: workspace.id, path: 'restricted.docx' },
        ...data,
      });
    const { base, versions, reviewOnly } = await call('open');
    assert.equal(reviewOnly, true);
    assert.deepEqual(versions, []);
    assert.equal((await call('reference')).reviewOnly, true);
    for (const action of ['checkpoint', 'export', 'replace']) {
      await assert.rejects(call(action, { bytes: original, base, head: null }), /read-only/);
    }
    await assert.rejects(
      call('replace', { bytes: await reviewedWord(), base, head: null }),
      /read-only/,
    );
    assert.deepEqual(readFileSync(file), Buffer.from(original));
  } finally {
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('PDF feedback stays read-only and progress is private to its project or attachment', async () => {
  const root = directory();
  const project = join(root, 'files-for-review');
  mkdirSync(project);
  const file = join(project, 'mentor.pdf');
  const bytes = Buffer.from('%PDF-1.7\n% Document header fixture');
  writeFileSync(file, bytes);
  const host = new Host(root, resources, 'test', native, new Credentials(root, secrets().store));
  try {
    const workspace = host.store.registerWorkspace(project, 'Drafts');
    const sessionId = host.store.beginDraft(workspace.id);
    const projectSource = { workspaceId: workspace.id, path: 'mentor.pdf' };
    const call = (action: string, data = {}) =>
      host.command('office_action', {
        action,
        sessionId,
        source: projectSource,
        ...data,
      });
    await assert.rejects(
      host.command('upload_asset', {
        sessionId,
        name: 'bad.pdf',
        dataBase64: Buffer.from('not a pdf').toString('base64'),
      }),
      /Invalid PDF/,
    );
    const asset = await host.command('upload_asset', {
      sessionId,
      name: 'mentor.pdf',
      dataBase64: bytes.toString('base64'),
    });
    const source = { assetId: asset.id };
    const resolveLink = (source: object, session = sessionId) =>
      host.command('resolve_file_reference', { sessionId: session, source });
    assert.equal((await resolveLink(source)).asset.id, asset.id);
    assert.equal((await resolveLink(projectSource)).workspace.id, workspace.id);
    assert.equal(await resolveLink({ ...projectSource, workspaceId: uuid() }), null);
    const { base, versions } = await call('open');
    assert.deepEqual(versions, []);
    const mark = 'a'.repeat(64);
    const input = { base, mark, done: true };
    await assert.rejects(call('replace', { bytes, base, head: null }), /Unsupported file type/);
    await assert.rejects(call('checkpoint', { bytes, base, head: null }), /Unsupported file type/);
    await assert.rejects(
      call('mark_feedback', { ...input, mark: 'a reviewer comment' }),
      /Invalid feedback status/,
    );
    await assert.rejects(call('mark_feedback', { ...input, base: '0'.repeat(64) }), /File changed/);
    assert.deepEqual(await call('mark_feedback', input), [mark]);
    assert.deepEqual(await call('mark_feedback', input), [mark]);
    assert.deepEqual(await call('feedback_progress', { source }), []);
    assert.deepEqual(await call('mark_feedback', { ...input, source }), [mark]);
    assert.deepEqual(await call('mark_feedback', { ...input, done: false }), []);
    assert.deepEqual(await call('feedback_progress', { source }), [mark]);
    assert.deepEqual(readFileSync(file), bytes);
    const settings = host.store.all(
      "SELECT key,value FROM settings WHERE key GLOB 'office-feedback:*'",
    );
    assert.equal(settings.length, 2);
    assert(!JSON.stringify(settings).includes('mentor.pdf'));
    host.store.materialize(sessionId);
    const other = host.store.beginDraft(workspace.id);
    assert.equal(await resolveLink(source), null);
    assert.equal(await resolveLink(source, other), null);
    assert.equal((await resolveLink(projectSource, other)).workspace.id, workspace.id);
    await assert.rejects(call('feedback_progress'), /Conversation changed/);
    assert.deepEqual(await call('feedback_progress', { sessionId: other }), []);
    await assert.rejects(call('feedback_progress', { source, sessionId: other }), /unavailable/);
    host.store.deleteSession(sessionId, (id) => host.vault.path(id));
    assert.equal(
      host.store.all("SELECT key FROM settings WHERE key GLOB 'office-feedback:*'").length,
      1,
    );
    host.store.removeWorkspace(workspace.id);
    assert.equal(
      host.store.all("SELECT key FROM settings WHERE key GLOB 'office-feedback:*'").length,
      0,
    );
  } finally {
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('office excerpt staging filters local fields, deduplicates per conversation and preserves attachment limits', async () => {
  const root = directory(),
    project = join(root, 'private-folder-name');
  mkdirSync(project);
  const host = new Host(root, resources, 'test', native, new Credentials(root, secrets().store));
  try {
    const workspace = host.store.registerWorkspace(project, 'Drafts');
    let sessionId = host.store.beginDraft(workspace.id);
    const passage = {
      label: 'Survey!C3',
      text: '=SUM(A3:B3)',
      display: '150',
      editable: true,
      draft: 'unapproved draft',
      key: 'local-only-key',
    };
    const stage = (args = {}) =>
      host.command('office_action', {
        action: 'excerpt',
        sessionId,
        source: { workspaceId: workspace.id, path: 'inputs/data.xlsx' },
        workspaceId: workspace.id,
        language: 'en',
        passages: [passage],
        ...args,
      });
    const [a] = await stage();
    assert.equal(a.sessionId, sessionId);
    assert.equal(a.kind, 'attachment');
    const text = readFileSync(host.vault.path(a.id), 'utf8');
    for (const keep of ['=SUM(A3:B3)', 'data.xlsx', 'Survey!C3', '150'])
      assert(text.includes(keep));
    for (const hidden of [
      workspace.id,
      'private-folder-name',
      'inputs/',
      passage.draft,
      passage.key,
    ])
      assert(!text.includes(hidden));
    assert.equal((await stage({ attached: [a.id] }))[0].id, a.id);
    const ids = [
      a.id,
      ...[1, 2, 3].map(
        (i) => host.vault.create(sessionId, i + '.txt', 'attachment', Buffer.from('old')).id,
      ),
    ];
    assert.equal((await stage({ attached: ids }))[0].id, a.id);
    await assert.rejects(
      stage({ passages: [{ ...passage, text: 'new' }], attached: ids }),
      /four attachments/,
    );
    await assert.rejects(stage({ passages: [{ ...passage, image: '/9j/' }] }), /Invalid review/);
    await assert.rejects(stage({ workspaceId: uuid() }), /Workspace changed/);
    assert.equal(host.vault.list().length, 4);
    host.store.materialize(sessionId);
    sessionId = host.store.beginDraft(workspace.id);
    await assert.rejects(stage({ attached: [a.id] }), /Conversation changed/);
    const [other] = await stage();
    assert.notEqual(other.id, a.id);
    assert.equal(other.sessionId, sessionId);
    assert(!host.runtime.child);
  } finally {
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Office output comparisons are bound to the exact project revision or same-session attachment', async () => {
  const { reviewedWord } = await import('../packages/capabilities/test/review-documents');
  const { hash } = await import('../apps/desktop/electron/util');
  const dir = directory(),
    project = join(dir, 'origin-project');
  mkdirSync(project);
  const file = join(project, 'mentor.docx'),
    bytes = Buffer.from(await reviewedWord()),
    checksum = hash(bytes);
  writeFileSync(file, bytes);
  const host = new Host(dir, resources, 'test', native, new Credentials(dir, secrets().store));
  try {
    const workspace = host.store.registerWorkspace(project, 'Research');
    const sessionId = host.store.beginDraft(workspace.id);
    host.store.materialize(sessionId);
    const attachment = host.vault.create(sessionId, 'paper.docx', 'attachment', bytes);
    const runId = uuid();
    host.run = { id: runId, sessionId, status: 'running' };
    const create = (source: object, digest = checksum) =>
      host.tool({
        name: 'create_artifact',
        runId,
        sessionId,
        operationId: uuid(),
        args: {
          name: 'copy.docx',
          dataBase64: bytes.toString('base64'),
          origin: { source, checksum: digest },
        },
      });
    await assert.rejects(
      create({ assetId: attachment.id }, '0'.repeat(64)),
      /Invalid comparison source/,
    );
    await assert.rejects(
      create({ workspaceId: workspace.id, path: '../paper.docx' }),
      /Unsupported project file/,
    );
    const first = await create({ assetId: attachment.id });
    const second = await create({ workspaceId: workspace.id, path: 'mentor.docx' });
    assert(first.hasOriginal && second.hasOriginal);
    assert(host.vault.list().filter((a) => a.hasOriginal).length === 2);
    const read = (assetId: string, action = 'origin', sid = sessionId) =>
      host.command('office_action', { sessionId: sid, source: { assetId }, action });
    assert.equal((await read(first.id, 'open')).hasOriginal, true);
    assert.deepEqual(Buffer.from((await read(second.id)).bytes), bytes);
    assert.equal((await read(first.id)).name, 'paper.docx');
    const external = Buffer.from(await reviewedWord('protected'));
    writeFileSync(file, external);
    await assert.rejects(read(second.id), /source file changed/);
    assert.deepEqual(Buffer.from((await read(first.id)).bytes), bytes);
    host.run = null;
    const other = host.store.beginDraft();
    await assert.rejects(read(first.id, 'origin', other), /File unavailable/);
    host.store.deleteSession(sessionId, (id) => host.vault.path(id));
    assert.equal(host.store.all('SELECT * FROM office_origins').length, 0);
    assert.deepEqual(readFileSync(file), external);
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a full source catalog retains older pinned imports without opening the documents', async () => {
  const root = directory();
  const host = new Host(root, resources, 'test', native, new Credentials(root, secrets().store));
  try {
    const sessionId = host.store.get('activeSessionId')!;
    host.store.materialize(sessionId);
    const asset = host.vault.create(sessionId, 'pinned.txt', 'attachment', Buffer.from('old'));
    const source = { assetId: asset.id };
    await host.command('office_action', { sessionId, action: 'pin_source', source, pinned: true });
    // Recent metadata without corresponding bytes. Browsing must not read it.
    host.store.run(
      `WITH RECURSIVE seq(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM seq WHERE n<2001)
       INSERT INTO assets(id,session_id,name,kind,extension,path,size,sha256,created_at)
       SELECT 'entry-'||n,?,n||'.txt','attachment','txt',n||'.txt',1,'test',?+n FROM seq`,
      sessionId,
      asset.createdAt,
    );
    const result = await host.command('office_action', { sessionId, action: 'source_files' });
    assert.equal(result.truncated, true);
    assert.equal(result.assets.length, 2001);
    assert.equal(result.assets[0].name, '2001.txt');
    assert.equal(result.assets[1999].name, '2.txt');
    assert.deepEqual(result.assets[2000].source, source);
    assert.equal(result.assets[2000].imported.at, asset.createdAt);
    assert.deepEqual(result.pins, [{ name: asset.name, source }]);
  } finally {
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('pinned sources share only project paths, recheck reads and cascade on owner deletion', async () => {
  const root = directory(),
    folder = join(root, 'reading');
  mkdirSync(folder);
  const host = new Host(root, resources, 'test', native, new Credentials(root, secrets().store));
  try {
    const workspaceId = host.store.registerWorkspace(folder, 'Research').id;
    const first = host.store.beginDraft(workspaceId);
    host.store.materialize(first);
    let sessionId = first;
    const asset = host.vault.create(first, 'thesis.txt', 'attachment', Buffer.from('private'));
    const file = { workspaceId, path: 'thesis.txt' },
      attachment = { assetId: asset.id };
    writeFileSync(join(folder, file.path), 'project only');
    const call = (action: string, data = {}) =>
      host.command('office_action', { sessionId, workspaceId, action, ...data });
    const pin = (source: object, pinned = true) => call('pin_source', { source, pinned });
    assert.deepEqual(await call('source_pins'), []);
    await pin(file);
    await pin(attachment);
    assert.deepEqual(await pin(attachment), [
      { name: file.path, source: attachment },
      { name: file.path, source: file },
    ]);
    const copy = host.vault.create(first, 'thesis.txt', 'attachment', Buffer.from('private'));
    const revised = host.vault.create(first, 'thesis.txt', 'artifact', Buffer.from('revised'));
    const catalog = await call('source_files');
    assert.equal(catalog.truncated, false);
    assert.deepEqual(catalog.pins, await call('source_pins'));
    assert.deepEqual(
      catalog.assets,
      [revised, copy, asset].map((item, i) => ({
        name: item.name,
        source: { assetId: item.id },
        imported: {
          at: item.createdAt,
          size: item.size,
          artifact: i === 0,
          variant: i === 0 ? 2 : 1,
          variants: 2,
          copy: i === 1 ? 2 : 1,
          copies: i === 0 ? 1 : 2,
        },
      })),
    );
    await assert.rejects(call('source_files', { workspaceId: uuid() }), /Workspace changed/);
    await assert.rejects(pin({ workspaceId, path: '../thesis.txt' }), /Unsupported project/);
    await assert.rejects(pin({ workspaceId: uuid(), path: file.path }), /Workspace changed/);
    await assert.rejects(call('source_pins', { workspaceId: uuid() }), /Workspace changed/);
    sessionId = host.store.beginDraft(workspaceId);
    await assert.rejects(call('source_pins', { sessionId: first }), /Conversation changed/);
    assert.deepEqual(await call('source_pins'), [{ name: file.path, source: file }]);
    assert.deepEqual((await call('source_files')).assets, []);
    await assert.rejects(call('source_files', { sessionId: first }), /Conversation changed/);
    await assert.rejects(pin(attachment, false), /File unavailable/);
    const fromDisk = async () => Buffer.from((await call('reference', { source: file })).bytes);
    assert.equal((await fromDisk()).toString(), 'project only');
    writeFileSync(join(folder, file.path), 'revised');
    assert.equal((await fromDisk()).toString(), 'revised');
    rmSync(join(folder, file.path));
    await assert.rejects(fromDisk());
    assert.deepEqual(await pin(file, false), []);
    await assert.rejects(pin(file));
    for (let i = 0; i <= 12; i++) {
      const path = 'source-' + i + '.txt';
      writeFileSync(join(folder, path), 'sample');
      if (i === 12) await assert.rejects(pin({ workspaceId, path }), /pin limit/);
      else await pin({ workspaceId, path });
    }
    host.store.deleteSession(first, (id) => host.vault.path(id));
    assert.equal(host.store.all('SELECT * FROM office_source_pins').length, 12);
    host.store.removeWorkspace(workspaceId);
    assert.equal(host.store.all('SELECT * FROM office_source_pins').length, 0);
    assert(!host.runtime.child);
  } finally {
    host.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
