import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import updaterPackage from 'electron-updater';
import { Updates } from '../apps/desktop/electron/updates';

test('real NSIS updater downloads only on click, falls back to a full HTTP download and rejects corrupt bytes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dlow-update-http-'));
  let payload = Buffer.from('benign fixture bytes; never an executable');
  let checksum = createHash('sha512').update(payload).digest('base64');
  let version = '0.5.0', corrupt = false;
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url!, 'http://localhost').pathname;
    requests.push(path);
    if (path === '/electron.yml') {
      const url = `DLOWAPI-${version}-win-x64.exe`;
      res.end(JSON.stringify({ version, files: [{ url, sha512: checksum, size: payload.length }], path: url, sha512: checksum }));
    } else if (path.endsWith('.exe')) {
      const bytes = corrupt ? Buffer.from('x'.repeat(payload.length)) : payload;
      res.writeHead(200, { 'Content-Length': bytes.length }); res.end(bytes);
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const configPath = join(root, 'app-update.yml');
  writeFileSync(configPath, 'updaterCacheDirName: isolated-update-test\n');
  // Use the installed updater's real downloader, checksum verifier and cache.
  // Only Electron's net transport is replaced with Node's loopback HTTP transport.
  const requireUpdater = createRequire(require.resolve('electron-updater'));
  const { ElectronHttpExecutor } = requireUpdater('./electronHttpExecutor');
  const executor = new ElectronHttpExecutor();
  executor.createRequest = (options: any, callback: any) => request(options, callback);
  const updater = new updaterPackage.NsisUpdater(undefined, {
    version: '0.4.0', name: 'isolated-update-test', isPackaged: true,
    appUpdateConfigPath: configPath, userDataPath: root, baseCachePath: root,
    async whenReady() {}, relaunch() { throw new Error('Must not launch'); },
    quit() { throw new Error('Must not install'); }, onQuit() {},
  });
  updater.logger = null;
  (updater as any).httpExecutor = executor;
  // Exercise the Windows feed on every test host without enabling the updater's
  // test mode, which changes differential-download failure handling.
  const providerOptions = (updater as any).createProviderRuntimeOptions.bind(updater);
  (updater as any).createProviderRuntimeOptions = () => ({ ...providerOptions(), platform: 'win32' });
  const updates = new Updates({ version: '0.4.0', enabled: true, platform: 'win32', mode: 'auto',
    feedUrl: `http://127.0.0.1:${port}/`, allowInsecureLocal: true, updater,
    beforeInstall() { throw new Error('Must not install'); }, changed() {},
  });
  try {
    await updates.check(true);
    assert.equal(updates.status.phase, 'available');
    assert(requests.every(path => path === '/electron.yml'));
    await updates.action('download_update');
    assert.equal(updates.status.phase, 'ready');
    assert(requests.some(path => path.endsWith('.blockmap')), 'Differential failure should fall back to a full download');
    assert.deepEqual(readFileSync(updater.installerPath!), payload);
    version = '0.6.0'; corrupt = true;
    payload = Buffer.from('different version benign fixture bytes');
    checksum = createHash('sha512').update(payload).digest('base64');
    await updates.check(true);
    await updates.action('download_update');
    assert.equal(updates.status.phase, 'error');
    assert(updates.status.error);
  } finally {
    updates.dispose(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
