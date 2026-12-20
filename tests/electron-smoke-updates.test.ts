import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Updates } from '../apps/desktop/electron/updates';
import {
  assertSmokeBuildInfo, clearedSmokeEnvironment, EMBEDDED_UPDATE_FEED,
  exerciseManualUpdateChecks, updateFixture, verifyEmbeddedManualUpdates,
  type SmokeBuildInfo,
} from '../tests-electron/smoke-updates';

const formal: SmokeBuildInfo = {
  version: '0.6.0', preview: false, lite: false, updates: true,
  updateSigned: false, updateFeedUrl: EMBEDDED_UPDATE_FEED,
};

test('smoke rejects a broken formal embedded config even when a feed override exists', () => {
  assertSmokeBuildInfo(formal, '0.6.0');
  for (const changed of [
    { version: '0.5.1' }, { preview: undefined }, { lite: true },
    { updates: false }, { updateSigned: true }, { updateFeedUrl: null },
    { updateFeedUrl: 'https://wrong.invalid/' },
  ]) assert.throws(() => assertSmokeBuildInfo({ ...formal, ...changed } as SmokeBuildInfo, '0.6.0'));
  assertSmokeBuildInfo({ ...formal, preview: true, updates: false, updateFeedUrl: null }, '0.6.0');
});

test('smoke clears inherited update overrides without changing the parent environment', () => {
  const inherited = {
    DLOW_UPDATE_FEED_URL: 'https://override.invalid/', DLOW_ALLOW_LOCAL_UPDATE_FEED: '1',
    ELECTRON_RUN_AS_NODE: '1', DLOW_ELECTRON_DEV: '1', DLOW_PET_DATA_DIR: '/unused-parent-profile',
  };
  const env = clearedSmokeEnvironment(inherited, '/unused-isolated-profile');
  for (const name of ['DLOW_UPDATE_FEED_URL', 'DLOW_ALLOW_LOCAL_UPDATE_FEED', 'ELECTRON_RUN_AS_NODE', 'DLOW_ELECTRON_DEV'])
    assert.equal(env[name], undefined);
  assert.equal(env.DLOW_PET_DATA_DIR, '/unused-isolated-profile');
  assert.equal(inherited.DLOW_UPDATE_FEED_URL, 'https://override.invalid/');
  assert.equal(inherited.DLOW_PET_DATA_DIR, '/unused-parent-profile');
});

test('real Updates verifies embedded feed, manual routing, offline retry and withdrawn stale clicks without network or opening', async () => {
  const report = await verifyEmbeddedManualUpdates(formal, clearedSmokeEnvironment({ DLOW_UPDATE_FEED_URL: 'https://override.invalid/' }, '/unused-profile'));
  assert.equal(report.kind, 'protocol');
  assert(report.checks.includes('equal-current'));
  assert(report.checks.includes('lower-no-downgrade'));
  assert(report.checks.includes('offline-click-retry-no-stale-open'));
  assert(report.checks.includes('withdrawn-click-rechecks-no-open'));
  assert(report.requests >= 15);
  await assert.rejects(verifyEmbeddedManualUpdates(formal, { DLOW_UPDATE_FEED_URL: 'https://override.invalid/' }), /cleared environment/);
});

test('native smoke scenario driver exercises the real Updates module over loopback HTTP only', async () => {
  const fixture = updateFixture(formal.version);
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(new URL(req.url!, 'http://localhost').pathname);
    res.writeHead(fixture.offline ? 503 : 200, { 'Content-Type': 'text/yaml' });
    res.end(fixture.offline ? 'offline' : fixture.manifest());
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const updates = new Updates({
    version: formal.version, enabled: true, mode: 'manual-download',
    platform: 'darwin', arch: 'arm64', feedUrl: `http://127.0.0.1:${port}/updates/`, allowInsecureLocal: true,
    changed() {}, beforeInstall() { throw new Error('Must not install'); },
    async openExternal() { throw new Error('Native check driver must never open downloads'); },
  });
  try {
    const checks = await exerciseManualUpdateChecks(name => updates.action(name), fixture, formal.version);
    assert.equal(checks.length, 6);
    assert.equal(paths.length, 6);
    assert(paths.every(path => path === '/updates/electron-mac.yml'), 'No installer endpoint is requested');
  } finally {
    updates.dispose();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
