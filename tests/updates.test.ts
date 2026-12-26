import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupInstalledUpdate } from '../apps/desktop/electron/windows-update-cache';
import {
  Updates,
  compareSemver,
  normalizeFeedUrl,
  parseUpdateManifestYaml,
  type AutoUpdaterLike,
  type UpdateStatus,
} from '../apps/desktop/electron/updates';
import {
  buildCnbDownloadBaseUrl,
  prepareUpdateFeed,
} from '../scripts/prepare-update-feed';

class MockAutoUpdater extends EventEmitter implements AutoUpdaterLike {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  channel: string | null = null;
  allowDowngrade = true;
  feedConfig: Parameters<AutoUpdaterLike['setFeedURL']>[0] | null = null;
  checkCalls = 0;
  downloadCalls = 0;
  installCalls = 0;
  nextCheck: (() => Promise<void>) | null = null;
  nextDownload: (() => Promise<void>) | null = null;
  nextInstall: (() => void) | null = null;

  setFeedURL(options: Parameters<AutoUpdaterLike['setFeedURL']>[0]) {
    this.feedConfig = options;
  }

  async checkForUpdates() {
    this.checkCalls++;
    this.emit('checking-for-update');
    if (this.nextCheck) await this.nextCheck();
  }

  async downloadUpdate() {
    this.downloadCalls++;
    if (this.nextDownload) await this.nextDownload();
  }

  installArgs: [boolean, boolean] | null = null;
  quitAndInstall(silent = false, forceRun = false) {
    this.installArgs = [silent, forceRun];
    this.installCalls++;
    this.nextInstall?.();
  }
}

test('semver comparison, feed URL validation, and electron YAML parsing handle CNB absolute URLs', () => {
  expect(compareSemver('0.5.0', '0.4.0')).toBe(1);
  expect(compareSemver('0.4.0', '0.4.0')).toBe(0);
  expect(compareSemver('0.4.0-beta.1', '0.4.0')).toBe(-1);
  expect(compareSemver('v0.10.0', '0.9.9')).toBe(1);

  expect(normalizeFeedUrl('https://updates.example.test/dlowapi')).toBe(
    'https://updates.example.test/dlowapi/',
  );
  expect(normalizeFeedUrl('http://updates.example.test/dlowapi')).toBeNull();
  expect(normalizeFeedUrl('http://127.0.0.1:8080/updates', true)).toBe(
    'http://127.0.0.1:8080/updates/',
  );

  const parsed = parseUpdateManifestYaml(
    [
      'version: 0.5.0',
      'files:',
      '  - url: https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-mac-arm64.zip',
      '    sha512: abc',
      '    size: 100',
      '  - url: https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-mac-arm64.dmg',
      '    sha512: def',
      '    size: 200',
      'path: https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-mac-arm64.zip',
      'releaseNotes: |-',
      '  - 支持顶栏绿色更新按钮',
      '  - 修复网络超时重试',
      "releaseDate: '2026-12-02T00:00:00.000Z'",
    ].join('\n'),
    'https://updates.example.test/dlowapi/',
    false, 'arm64',
  );
  expect(parsed).not.toBeNull();
  expect(parsed!.version).toBe('0.5.0');
  expect(parsed!.notes).toBe('- 支持顶栏绿色更新按钮\n- 修复网络超时重试');
  expect(parsed!.preferredDownloadUrl).toBe(
    'https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-mac-arm64.dmg',
  );
});

test('auto updater checks silently without auto-downloading and only downloads/installs on user action', async () => {
  const mock = new MockAutoUpdater();
  const events: UpdateStatus[] = [];
  let beforeInstallCount = 0;

  const updates = new Updates({
    version: '0.4.0',
    enabled: true,
    feedUrl: 'https://updates.example.test/dlowapi',
    mode: 'auto',
    platform: 'win32',
    changed: (status) => events.push(status),
    beforeInstall: () => {
      beforeInstallCount++;
    },
    updater: mock,
  });

  expect(mock.autoDownload).toBe(false);
  expect(mock.autoInstallOnAppQuit).toBe(false);
  expect(mock.channel).toBe('electron');
  expect(mock.feedConfig).toEqual({
    provider: 'generic',
    url: 'https://updates.example.test/dlowapi/',
    channel: 'electron',
    useMultipleRangeRequest: false,
  });

  // Silent check failure must stay quiet and not surface an error state.
  mock.nextCheck = async () => {
    mock.emit('error', new Error('network down'));
  };
  await updates.check(true);
  expect(updates.status.phase).toBe('idle');
  expect(updates.status.error).toBeNull();

  // Silent check finding a new version emits available, without downloading.
  mock.nextCheck = async () => {
    mock.emit('update-available', {
      version: '0.5.0',
      releaseNotes: '<p>Bug fixes</p>',
    });
  };
  await updates.check(true);
  expect(updates.status.phase).toBe('available');
  expect(updates.status.version).toBe('0.5.0');
  expect(updates.status.notes).toBe('Bug fixes');
  expect(mock.downloadCalls).toBe(0);

  // User clicks download -> progress -> ready -> user clicks install.
  mock.nextDownload = async () => {
    mock.emit('download-progress', { transferred: 50 * 1048576, total: 100 * 1048576 });
    mock.emit('update-downloaded', { version: '0.5.0' });
  };
  await updates.action('download_update');
  expect(mock.downloadCalls).toBe(1);
  expect(updates.status.phase).toBe('ready');

  await updates.action('install_update');
  expect(beforeInstallCount).toBe(1);
  expect(mock.installCalls).toBe(1);
  expect(mock.installArgs).toEqual([true, true]);
  expect(updates.status.phase).toBe('installing');
  expect(events.some((item) => item.phase === 'downloading')).toBe(true);
});

test('disabled updater keeps preview manual upgrade error contract', async () => {
  const updates = new Updates({
    version: '0.4.0',
    enabled: false,
    feedUrl: null,
    changed: () => {},
    beforeInstall: () => {},
  });
  const result = await updates.action('check_update');
  expect(result.phase).toBe('error');
  expect(result.error).toContain('手动升级');
});

function autoFixture(platform: NodeJS.Platform = 'win32', prepare?: () => Promise<void>) {
  const mock = new MockAutoUpdater();
  let version = '0.5.0';
  let checksum = 'first-payload';
  let source = 'https://download.example.test/first.exe';
  let selectedUrl = '';
  let downloadedUrl = '';
  let locked = false;
  mock.nextCheck = async () => {
    selectedUrl = source;
    if (version === '0.4.0') mock.emit('update-not-available');
    else mock.emit('update-available', { version, files: [{ url: source, sha512: checksum, size: 100 }] });
  };
  mock.nextDownload = async () => { downloadedUrl = selectedUrl; mock.emit('update-downloaded'); };
  const updates = new Updates({ version: '0.4.0', enabled: true, mode: 'auto',
    feedUrl: 'https://updates.example.test/', updater: mock, changed() {},
    platform, async beforeInstall() { await prepare?.(); locked = true; }, installFailed() { locked = false; } });
  return { mock, updates, locked: () => locked, downloadedUrl: () => downloadedUrl,
    publish(v = version, hash = checksum, url = source) { version = v; checksum = hash; source = url; } };
}

test('Windows waits for backup, rejects duplicate restarts and skips the wizard only on Windows', async () => {
  for (const platform of ['win32', 'darwin'] as const) {
    let finish!: () => void;
    let notify!: () => void;
    const started = new Promise<void>(resolve => { notify = resolve; });
    const f = autoFixture(platform, () => new Promise<void>(resolve => { finish = resolve; notify(); }));
    await f.updates.check(true);
    await f.updates.action('download_update');
    const installing = f.updates.action('install_update');
    await started;
    expect(f.mock.installCalls).toBe(0);
    await expect(f.updates.action('install_update')).rejects.toThrow('An update operation is running');
    finish();
    await installing;
    expect(f.mock.installCalls).toBe(1);
    expect(f.mock.installArgs).toEqual([platform === 'win32', true]);
  }
});

test('failed update preparation keeps the download, explains the problem and allows a safe retry', async () => {
  const reason = 'Cannot create the update backup. The update was not installed.';
  let failure = reason;
  const f = autoFixture('win32', async () => { if (failure) throw new Error(failure); });
  await f.updates.check(true);
  await f.updates.action('download_update');
  expect(await f.updates.action('install_update')).toMatchObject({ phase: 'ready', error: reason });
  failure = 'private OS path';
  expect((await f.updates.action('install_update')).error).not.toContain(failure);
  expect(f.mock.installCalls).toBe(0);
  expect(f.locked()).toBe(false);
  failure = '';
  await f.updates.action('install_update');
  expect(f.mock.downloadCalls).toBe(1);
  expect(f.mock.installCalls).toBe(1);
});

test('background refresh clears withdrawn updates and download preflight uses a changed mirror', async () => {
  const f = autoFixture();
  await f.updates.check(true);
  f.publish('0.4.0');
  await f.updates.check(true);
  expect(f.updates.status.phase).toBe('idle');
  expect(f.updates.status.version).toBeNull();
  f.publish('0.5.0');
  await f.updates.check(true);
  f.publish('0.5.0', 'first-payload', 'https://backup.example.test/new.exe');
  await f.updates.action('download_update');
  expect(f.downloadedUrl()).toBe('https://backup.example.test/new.exe');
  expect(f.mock.downloadCalls).toBe(1);
});

test('withdrawn or newer release requires fresh consent instead of downloading a cached candidate', async () => {
  for (const nextVersion of ['0.4.0', '0.6.0']) {
    const f = autoFixture();
    await f.updates.check(true);
    f.publish(nextVersion);
    await f.updates.action('download_update');
    expect(f.mock.downloadCalls).toBe(0);
    expect(f.updates.status.phase).toBe(nextVersion === '0.4.0' ? 'current' : 'available');
  }
});

test('cached installers cannot run after withdrawal, same-version replacement, or failed verification request', async () => {
  for (const change of ['withdraw', 'replace', 'offline']) {
    const f = autoFixture();
    await f.updates.check(true);
    await f.updates.action('download_update');
    if (change === 'withdraw') f.publish('0.4.0');
    if (change === 'replace') f.publish('0.5.0', 'replacement-payload');
    if (change === 'offline') f.mock.nextCheck = async () => { throw new Error('offline'); };
    await f.updates.action('install_update');
    expect(f.mock.installCalls).toBe(0);
    expect(f.locked()).toBe(false);
  }
});

test('failed downloads can retry and synchronous, emitted, or cancelled install failures release the host', async () => {
  const f = autoFixture();
  await f.updates.check(true);
  f.mock.nextDownload = async () => { throw new Error('connection lost'); };
  await f.updates.action('download_update');
  expect(f.updates.status.phase).toBe('error');
  f.mock.nextDownload = async () => { f.mock.emit('update-downloaded'); };
  await f.updates.action('download_update');
  expect(f.updates.status.phase).toBe('ready');
  for (const failure of ['throw', 'event', 'quit-cancelled']) {
    f.mock.nextInstall = () => {
      if (failure === 'throw') throw new Error('installer blocked');
      if (failure === 'event') f.mock.emit('error', new Error('installer blocked'));
    };
    await f.updates.action('install_update');
    if (failure === 'quit-cancelled') f.updates.cancelInstall();
    expect(f.locked()).toBe(false);
    expect(f.updates.status.phase).toBe('ready');
    expect(f.updates.status.error).toBeTruthy();
  }
});

test('concurrent check and download clicks do not race or start duplicate downloads', async () => {
  const f = autoFixture();
  await f.updates.check(true);
  let finish!: () => void;
  f.mock.nextDownload = () => new Promise<void>(resolve => { finish = () => { f.mock.emit('update-downloaded'); resolve(); }; });
  const downloading = f.updates.action('download_update');
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  await expect(f.updates.action('download_update')).rejects.toThrow(/operation is running/);
  await f.updates.action('check_update');
  expect(f.mock.downloadCalls).toBe(1);
  finish();
  await downloading;
});

test('Mac manual downloads select compatible arm64/x64/universal files and never an EXE', () => {
  const manifest = ['version: 0.5.0', 'files:',
    '  - url: DLOWAPI-0.5.0-mac-arm64.dmg', '  - url: DLOWAPI-0.5.0-mac-x64.dmg',
    '  - url: DLOWAPI-0.5.0-win-x64.exe'].join('\n');
  expect(parseUpdateManifestYaml(manifest, 'https://example.test/', false, 'x64', 'darwin')?.preferredDownloadUrl).toEndWith('mac-x64.dmg');
  expect(parseUpdateManifestYaml(manifest, 'https://example.test/', false, 'arm64', 'darwin')?.preferredDownloadUrl).toEndWith('mac-arm64.dmg');
  const incompatible = 'version: 0.5.0\nfiles:\n  - url: DLOWAPI-0.5.0-mac-arm64.dmg';
  expect(parseUpdateManifestYaml(incompatible, 'https://example.test/', false, 'x64', 'darwin')?.preferredDownloadUrl).toBeNull();
  expect(parseUpdateManifestYaml(incompatible.replace('arm64', 'universal'), 'https://example.test/', false, 'x64', 'darwin')?.preferredDownloadUrl).toEndWith('universal.dmg');
});

test('manual-download mode reads real HTTP manifest and opens safe external DMG link on click', async () => {
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/dlowapi/electron-mac.yml')) {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8' });
      res.end(
        [
          'version: 0.5.0',
          'files:',
          '  - url: https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-mac-arm64.zip',
          '    sha512: aaa',
          '    size: 10',
          '  - url: https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-mac-arm64.dmg',
          '    sha512: bbb',
          '    size: 20',
          'path: https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-mac-arm64.zip',
          'releaseNotes: |-',
          '  Mac 离线与界面优化',
          "releaseDate: '2026-12-02T00:00:00.000Z'",
        ].join('\n'),
      );
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address() as { port: number };
  const opened: string[] = [];

  try {
    const updates = new Updates({
      version: '0.4.0',
      enabled: true,
      feedUrl: `http://127.0.0.1:${port}/dlowapi/`,
      mode: 'manual-download',
      platform: 'darwin',
      arch: 'arm64',
      allowInsecureLocal: true,
      changed: () => {},
      beforeInstall: () => {},
      openExternal: async (url) => {
        opened.push(url);
      },
    });
    const checked = await updates.check(true);
    expect(checked.phase).toBe('available');
    expect(checked.version).toBe('0.5.0');
    expect(checked.notes).toBe('Mac 离线与界面优化');
    expect(checked.downloadUrl).toBe(
      'https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-mac-arm64.dmg',
    );
    expect(opened).toHaveLength(0);

    await updates.action('download_update');
    expect(opened).toEqual([
      'https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-mac-arm64.dmg',
    ]);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test('prepare-update-feed generates electron.yml and electron-mac.yml pointing to CNB URLs with real hashes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dlow-feed-'));
  const releaseDir = join(dir, 'release');
  const outputDir = join(dir, 'out');
  writeFileSync(join(dir, 'keep'), '');
  rmSync(join(dir, 'keep'));
  try {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(releaseDir, { recursive: true });
    const winBytes = Buffer.from('fake-win-nsis-installer-payload');
    const macZipBytes = Buffer.from('fake-mac-zip-payload');
    const macDmgBytes = Buffer.from('fake-mac-dmg-payload');
    writeFileSync(join(releaseDir, 'Waven-0.5.0-win-x64.exe'), winBytes);
    writeFileSync(join(releaseDir, 'Waven-0.5.0-win-x64.exe.blockmap'), 'win-blockmap');
    writeFileSync(join(releaseDir, 'Waven-0.5.0-mac-arm64.zip'), macZipBytes);
    writeFileSync(join(releaseDir, 'Waven-0.5.0-mac-arm64.zip.blockmap'), 'mac-blockmap');
    writeFileSync(join(releaseDir, 'Waven-0.5.0-mac-arm64.dmg'), macDmgBytes);

    const baseUrl = buildCnbDownloadBaseUrl('dlow/releases', 'v0.5.0');
    expect(baseUrl).toBe('https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/');

    const result = await prepareUpdateFeed({
      releaseDir,
      outputDir,
      downloadBaseUrl: baseUrl,
      version: '0.5.0',
      notes: '1. 新增顶栏更新胶囊\n2. 优化下载速度',
      releaseDate: '2026-12-02T08:00:00.000Z',
    });

    expect(result.feedFiles.map((p) => p.replace(/\\/g, '/'))).toEqual([
      join(result.directory, 'electron.yml').replace(/\\/g, '/'),
      join(result.directory, 'electron-mac.yml').replace(/\\/g, '/'),
    ]);
    expect(result.uploadAssets.length).toBe(5);

    const winYaml = readFileSync(join(result.directory, 'electron.yml'), 'utf8');
    const expectedWinSha512 = createHash('sha512').update(winBytes).digest('base64');
    expect(winYaml).toContain('version: 0.5.0');
    expect(winYaml).toContain(
      'url: https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/Waven-0.5.0-win-x64.exe',
    );
    expect(winYaml).toContain(`sha512: ${expectedWinSha512}`);
    expect(winYaml).toContain('  1. 新增顶栏更新胶囊');

    const macYaml = readFileSync(join(result.directory, 'electron-mac.yml'), 'utf8');
    expect(macYaml).toContain('Waven-0.5.0-mac-arm64.zip');
    expect(macYaml).toContain('Waven-0.5.0-mac-arm64.dmg');

    const parsedMac = parseUpdateManifestYaml(macYaml, 'https://updates.example.test/dlowapi/', false, 'arm64');
    expect(parsedMac?.preferredDownloadUrl).toBe(
      'https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/Waven-0.5.0-mac-arm64.dmg',
    );

    // Missing blockmap must fail by default.
    rmSync(join(releaseDir, 'Waven-0.5.0-win-x64.exe.blockmap'));
    await expect(
      prepareUpdateFeed({
        releaseDir,
        outputDir,
        downloadBaseUrl: baseUrl,
        version: '0.5.0',
        platform: 'win',
      }),
    ).rejects.toThrow(/Missing blockmap file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('release feeds reject preview-only packages and isolate each validated upload plan', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dlow-feed-isolation-'));
  const releaseDir = join(dir, 'release'), outputDir = join(dir, 'out');
  mkdirSync(releaseDir);
  const artifact = (name: string) => {
    writeFileSync(join(releaseDir, name), 'fixture payload');
    if (!name.endsWith('.dmg')) writeFileSync(join(releaseDir, name + '.blockmap'), 'fixture blockmap');
  };
  const options = { releaseDir, outputDir, version: '0.5.0', downloadBaseUrl: 'https://example.test/v0.5.0/' };
  try {
    artifact('Waven Preview-0.5.0-win-x64.exe');
    await expect(prepareUpdateFeed({ ...options, platform: 'win' })).rejects.toThrow(/Preview/);
    artifact('Waven Preview-0.5.0-mac-arm64.dmg');
    await expect(prepareUpdateFeed({ ...options, platform: 'mac' })).rejects.toThrow(/Preview/);
    artifact('DLOWAPI-0.5.0-win-x64.exe');
    artifact('DLOWAPI-0.5.0-mac-arm64.dmg');
    const mac = await prepareUpdateFeed({ ...options, platform: 'mac' });
    const win = await prepareUpdateFeed({ ...options, platform: 'win' });
    expect(mac.directory).not.toBe(win.directory);
    expect(readdirSync(win.directory).sort()).toEqual(['SHA256SUMS.txt', 'electron.yml', 'upload-plan.json']);
    expect(win.uploadAssets.every(file => !file.includes('Preview'))).toBe(true);
    expect(JSON.parse(readFileSync(win.uploadPlanFile, 'utf8')).feedFiles).toEqual(win.feedFiles);
    // Failed multi-platform validation must not produce even a Windows announcement.
    artifact('DLOWAPI-0.5.0-mac-arm64.zip');
    rmSync(join(releaseDir, 'DLOWAPI-0.5.0-mac-arm64.zip.blockmap'));
    const before = readdirSync(outputDir).sort();
    await expect(prepareUpdateFeed(options)).rejects.toThrow(/Missing blockmap/);
    expect(readdirSync(outputDir).sort()).toEqual(before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cleanup removes only an installed Waven payload and preserves the delta base and future updates', async () => {
  const cache = mkdtempSync(join(tmpdir(), 'waven-update-cache-'));
  try {
    const pending = join(cache, 'pending');
    mkdirSync(pending);
    const installed = 'Waven-0.6.2-win-x64.exe';
    const future = 'Waven-0.6.3-win-x64.exe';
    const meta = join(pending, 'update-info.json');
    const keep = [
      join(cache, 'installer.exe'), join(cache, 'current.blockmap'),
      join(pending, future), join(pending, 'other.exe'), join(cache, 'companion.sqlite'),
      join(pending, 'current.blockmap'),
    ];
    for (const file of [...keep, join(pending, installed)]) writeFileSync(file, 'keep');
    writeFileSync(meta, JSON.stringify({ fileName: future }));
    await cleanupInstalledUpdate(cache, '0.6.1');
    expect(existsSync(join(pending, installed))).toBe(true);
    await cleanupInstalledUpdate(cache, '0.6.2');
    expect(existsSync(join(pending, installed))).toBe(false);
    expect(JSON.parse(readFileSync(meta, 'utf8')).fileName).toBe(future);
    for (const file of keep) expect(readFileSync(file, 'utf8')).toBe('keep');
    await cleanupInstalledUpdate(cache, '0.6.3');
    expect(existsSync(join(pending, future))).toBe(false);
    expect(existsSync(meta)).toBe(false);
    expect(existsSync(join(pending, 'current.blockmap'))).toBe(false);
    expect(readFileSync(join(cache, 'current.blockmap'), 'utf8')).toBe('keep');
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

test('cleanup leaves a redirected pending directory untouched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'waven-cache-link-'));
  try {
    const cache = join(root, 'cache');
    const other = join(root, 'other');
    mkdirSync(cache);
    mkdirSync(other);
    const file = join(other, 'Waven-0.6.2-win-x64.exe');
    writeFileSync(file, 'keep');
    symlinkSync(other, join(cache, 'pending'), process.platform === 'win32' ? 'junction' : 'dir');
    await cleanupInstalledUpdate(cache, '0.6.2');
    expect(readFileSync(file, 'utf8')).toBe('keep');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('insufficient space for a reconstructed EXE stops download before the updater writes bytes', async () => {
  const cache = mkdtempSync(join(tmpdir(), 'waven-space-'));
  try {
    const updater = new MockAutoUpdater();
    updater.nextCheck = async () => {
      updater.emit('update-available', {
        version: '0.6.2',
        files: [{ url: 'Waven-0.6.2-win-x64.exe', size: Number.MAX_SAFE_INTEGER, sha512: 'fixture' }],
      });
    };
    const updates = new Updates({
      platform: 'win32', version: '0.6.1', feedUrl: 'https://example.test/',
      enabled: true, windowsCacheDir: cache, updater, changed() {}, beforeInstall() {},
    });
    await updates.check();
    const result = await updates.action('download_update');
    expect(result.phase).toBe('error');
    expect(result.error).toContain('Not enough space');
    expect(updater.downloadCalls).toBe(0);
    expect(updater.installCalls).toBe(0);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});
