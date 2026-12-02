import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  feedConfig: { provider: 'generic'; url: string; channel?: string } | null = null;
  checkCalls = 0;
  downloadCalls = 0;
  installCalls = 0;
  nextCheck: (() => Promise<void>) | null = null;
  nextDownload: (() => Promise<void>) | null = null;

  setFeedURL(options: { provider: 'generic'; url: string; channel?: string }) {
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

  quitAndInstall() {
    this.installCalls++;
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
    writeFileSync(join(releaseDir, 'DLOWAPI-0.5.0-win-x64.exe'), winBytes);
    writeFileSync(join(releaseDir, 'DLOWAPI-0.5.0-win-x64.exe.blockmap'), 'win-blockmap');
    writeFileSync(join(releaseDir, 'DLOWAPI-0.5.0-mac-arm64.zip'), macZipBytes);
    writeFileSync(join(releaseDir, 'DLOWAPI-0.5.0-mac-arm64.zip.blockmap'), 'mac-blockmap');
    writeFileSync(join(releaseDir, 'DLOWAPI-0.5.0-mac-arm64.dmg'), macDmgBytes);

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
      join(outputDir, 'electron.yml').replace(/\\/g, '/'),
      join(outputDir, 'electron-mac.yml').replace(/\\/g, '/'),
    ]);
    expect(result.uploadAssets.length).toBe(5);

    const winYaml = readFileSync(join(outputDir, 'electron.yml'), 'utf8');
    const expectedWinSha512 = createHash('sha512').update(winBytes).digest('base64');
    expect(winYaml).toContain('version: 0.5.0');
    expect(winYaml).toContain(
      'url: https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-win-x64.exe',
    );
    expect(winYaml).toContain(`sha512: ${expectedWinSha512}`);
    expect(winYaml).toContain('  1. 新增顶栏更新胶囊');

    const macYaml = readFileSync(join(outputDir, 'electron-mac.yml'), 'utf8');
    expect(macYaml).toContain('DLOWAPI-0.5.0-mac-arm64.zip');
    expect(macYaml).toContain('DLOWAPI-0.5.0-mac-arm64.dmg');

    const parsedMac = parseUpdateManifestYaml(macYaml, 'https://updates.example.test/dlowapi/');
    expect(parsedMac?.preferredDownloadUrl).toBe(
      'https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-mac-arm64.dmg',
    );

    // Missing blockmap must fail by default.
    rmSync(join(releaseDir, 'DLOWAPI-0.5.0-win-x64.exe.blockmap'));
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
