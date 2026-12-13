import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { Updates, type UpdateStatus } from '../apps/desktop/electron/updates';

export const EMBEDDED_UPDATE_FEED = 'https://updates.dlowapi.me/dlowapi/';
export const PREVIEW_UPDATE_ERROR =
  '此 Electron 预览版请通过新安装包手动升级。/ Install a newer Electron preview manually.';
export const UPDATE_RETRY_ERROR = 'Cannot verify or download this update. Try again later.';
export interface SmokeBuildInfo {
  version: string;
  preview: boolean;
  lite?: boolean;
  updates: boolean;
  updateFeedUrl?: string | null;
  updateSigned?: boolean;
}

export function readSmokeBuildInfo(desktop: string, executable?: string): SmokeBuildInfo {
  if (!executable) return JSON.parse(readFileSync(join(desktop, 'electron-dist/build-info.json'), 'utf8'));
  const resources = process.platform === 'darwin'
    ? resolve(dirname(executable), '../Resources') : join(dirname(executable), 'resources');
  const requireDesktop = createRequire(join(desktop, 'package.json'));
  // Reuse the packager's archive reader; never unpack/copy the application.
  const requireBuilder = createRequire(requireDesktop.resolve('electron-builder'));
  const asar = requireBuilder('@electron/asar');
  return JSON.parse(asar.extractFile(join(resources, 'app.asar'), 'electron-dist/build-info.json').toString('utf8'));
}

export function assertSmokeBuildInfo(info: SmokeBuildInfo, expectedVersion: string): void {
  assert.equal(info.version, expectedVersion, 'Smoke target must match the source version');
  if (info.preview === true) {
    assert.equal(info.updates, false);
    assert.equal(info.updateFeedUrl, null);
    return;
  }
  assert.equal(info.preview, false);
  assert.equal(info.lite, false);
  assert.equal(info.updates, true, 'Formal builds must enable embedded updates');
  assert.equal(info.updateSigned, false, 'This smoke suite covers unsigned manual-download builds');
  assert.equal(info.updateFeedUrl, EMBEDDED_UPDATE_FEED, 'Environment must not mask missing/wrong embedded feed');
}

export function clearedSmokeEnvironment(source: NodeJS.ProcessEnv, dataDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source, DLOW_PET_DATA_DIR: dataDir };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'DLOW_ELECTRON_DEV', 'DLOW_UPDATE_FEED_URL', 'DLOW_ALLOW_LOCAL_UPDATE_FEED'])
    delete env[key];
  return env;
}

export function updateFixture(currentVersion: string) {
  assert.match(currentVersion, /^\d+\.\d+\.\d+$/);
  const [major, minor, patch] = currentVersion.split('.').map(Number);
  const higherVersion = `${major}.${minor}.${patch + 1}`;
  assert.notEqual(currentVersion, '0.0.0', 'A lower release is required for the downgrade case');
  return {
    version: currentVersion,
    higherVersion,
    offline: false,
    manifest() {
      // ZIP compatibility fields deliberately precede a wrong-architecture DMG.
      // The real parser must still choose the Apple Silicon DMG.
      return `version: ${this.version}\nfiles:\n  - url: https://downloads.invalid/Waven-${this.version}-mac-arm64.zip\n  - url: https://downloads.invalid/Waven-${this.version}-mac-x64.dmg\n  - url: https://downloads.invalid/Waven-${this.version}-mac-arm64.dmg\npath: https://downloads.invalid/Waven-${this.version}-mac-arm64.zip\nreleaseNotes: Local smoke fixture\n`;
    },
  };
}

type InvokeUpdate = (name: string) => Promise<UpdateStatus>;
export async function exerciseManualUpdateChecks(
  invoke: InvokeUpdate, fixture: ReturnType<typeof updateFixture>, currentVersion: string,
): Promise<string[]> {
  const check = async (phase: 'current' | 'available' | 'error') => {
    const state = await invoke('check_update');
    assert.equal(state.mode, 'manual-download');
    assert.equal(state.currentVersion, currentVersion);
    assert.equal(state.phase, phase);
    assert.equal(state.downloaded, 0);
    if (phase === 'current') {
      assert.equal(state.version, null);
      assert.equal(state.downloadUrl, null);
      assert.equal(state.notes, null);
      assert.equal(state.error, null);
    } else if (phase === 'available') {
      assert.equal(state.version, fixture.higherVersion);
      assert.equal(state.downloadUrl, `https://downloads.invalid/Waven-${fixture.higherVersion}-mac-arm64.dmg`);
      assert.equal(state.error, null);
    } else {
      assert.equal(state.error, UPDATE_RETRY_ERROR, 'Offline is an explicit retryable failure, never current');
    }
    return state;
  };
  fixture.version = currentVersion;
  await check('current');
  fixture.version = fixture.higherVersion;
  await check('available');
  fixture.version = '0.0.0';
  await check('current');
  fixture.offline = true;
  await check('error');
  fixture.offline = false;
  fixture.version = fixture.higherVersion;
  await check('available');
  fixture.version = currentVersion;
  await check('current');
  return ['equal-current', 'higher-available-arm64-DMG', 'lower-no-downgrade', 'offline-error', 'retry-available', 'withdrawn-current'];
}

// Protocol evidence only: the real Updates state machine uses embedded config,
// but transport and external opening are injected. No network or native installer.
export async function verifyEmbeddedManualUpdates(info: SmokeBuildInfo, env: NodeJS.ProcessEnv) {
  assert.equal(env.DLOW_UPDATE_FEED_URL, undefined, 'Embedded-feed verification requires a cleared environment');
  assert.equal(env.DLOW_ALLOW_LOCAL_UPDATE_FEED, undefined);
  assertSmokeBuildInfo(info, info.version);
  assert.equal(info.preview, false);
  const fixture = updateFixture(info.version);
  const requests: string[] = [], opened: string[] = [];
  const updates = new Updates({
    version: info.version, enabled: info.updates, feedUrl: info.updateFeedUrl,
    mode: 'manual-download', platform: 'darwin', arch: 'arm64',
    fetcher: (async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin + url.pathname, `${EMBEDDED_UPDATE_FEED}electron-mac.yml`);
      assert(url.searchParams.has('noCache'));
      assert.deepEqual(init?.headers, { 'Cache-Control': 'no-cache' });
      requests.push(url.href);
      if (fixture.offline) throw new TypeError('Isolated offline fixture');
      return new Response(fixture.manifest());
    }) as typeof fetch,
    changed() {},
    beforeInstall() { throw new Error('Smoke must never install'); },
    async openExternal(url) { opened.push(url); },
  });
  try {
    assert.equal(updates.feedUrl, info.updateFeedUrl);
    assert.equal(updates.enabled, true);
    const checks = await exerciseManualUpdateChecks(name => updates.action(name), fixture, info.version);
    assert.deepEqual(opened, [], 'Checking never opens a browser');
    // A permitted click resolves to a recorder, never shell.openExternal.
    fixture.version = fixture.higherVersion;
    await updates.action('check_update');
    await updates.action('download_update');
    assert.deepEqual(opened, [`https://downloads.invalid/Waven-${fixture.higherVersion}-mac-arm64.dmg`]);
    opened.length = 0;
    for (const withdrawnVersion of [info.version, '0.0.0']) {
      fixture.version = fixture.higherVersion;
      await updates.action('check_update');
      fixture.version = withdrawnVersion;
      const before = requests.length;
      const state = await updates.action('download_update');
      assert.equal(requests.length, before + 1, 'Old download action must re-read the feed');
      assert.equal(state.phase, 'current');
      assert.equal(state.downloadUrl, null);
      assert.deepEqual(opened, [], 'Withdrawn candidate must never open the old URL');
    }
    fixture.version = fixture.higherVersion;
    await updates.action('check_update');
    fixture.offline = true;
    const offline = await updates.action('download_update');
    assert.equal(offline.phase, 'error');
    assert.equal(offline.error, UPDATE_RETRY_ERROR);
    assert.deepEqual(opened, [], 'Offline preflight cannot use a cached external URL');
    fixture.offline = false;
    fixture.version = info.version;
    const retry = await updates.action('download_update');
    assert.equal(retry.phase, 'current');
    assert.equal(retry.downloadUrl, null);
    assert.deepEqual(opened, [], 'Retry after withdrawal cannot open a cached external URL');
    assert.equal(updates.status.downloaded, 0);
    return { kind: 'protocol' as const, checks: [...checks, 'embedded-config-env-cleared', 'recorded-external-DMG-only', 'withdrawn-click-rechecks-no-open', 'offline-click-retry-no-stale-open'], requests: requests.length };
  } finally {
    updates.dispose();
  }
}
