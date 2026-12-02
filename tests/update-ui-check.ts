/** Live source UI check for topbar green Update pill, popover details, click-to-download, and restart flow. */
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createServer } from '../apps/desktop/node_modules/vite/dist/node/index.js';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';

const resources = resolve('apps/desktop/resources');
const metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const dev = await createServer({
  root: resolve('apps/desktop'),
  configFile: resolve('apps/desktop/vite.config.ts'),
  server: { port: 0, strictPort: false, open: false },
});
await dev.listen();
const address = dev.httpServer!.address() as { port: number };
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', metadata.executable),
  headless: true,
});

const now = Date.now();
const state: any = {
  appVersion: '0.4.0',
  settings: {
    provider: { baseUrl: 'https://example.test/v1', model: 'fixture-model', hasApiKey: false },
    petSize: 160,
    reducedMotion: true,
    language: 'zh',
    activeSkin: 'dlow.white-bear',
    capabilities: { office: true, browser: true },
  },
  workspaces: [],
  sessions: [
    {
      id: 'session-1',
      title: '自动更新界面验收',
      workspace: null,
      messages: [],
      createdAt: now,
      updatedAt: now,
    },
  ],
  archivedSessions: [],
  activeSessionId: 'session-1',
  reminders: [],
  assets: [],
  approvals: [],
  skills: [],
  run: null,
  runtime: { state: 'stopped' },
  account: {
    status: 'signed_out',
    baseUrl: 'https://example.invalid',
    display: { kind: 'QUOTA', symbol: '', rate: 1 },
    subscriptions: [],
  },
};

try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  await page.addInitScript((initialState) => {
    const listeners = new Map<string, Set<(payload: any) => void>>();
    let snapshot = structuredClone(initialState);
    let updateStatus: any = {
      phase: 'idle',
      currentVersion: '0.4.0',
      downloaded: 0,
      total: null,
      error: null,
      mode: 'auto',
    };
    const calls: string[] = [];
    const emit = (name: string, payload: any) => {
      for (const listener of listeners.get(name) ?? []) listener(payload);
    };
    (window as any).__updateCalls = calls;
    (window as any).__emitUpdate = (next: any) => {
      updateStatus = next;
      emit('app-update', next);
    };
    (window as any).__setBusy = (busy: boolean) => {
      snapshot = {
        ...snapshot,
        run: busy ? { id: 'run-1', sessionId: 'session-1', status: 'running' } : null,
      };
      emit('host-changed', snapshot);
    };
    (window as any).__setLang = (language: 'zh' | 'en') => {
      snapshot = { ...snapshot, settings: { ...snapshot.settings, language } };
      emit('host-changed', snapshot);
    };
    (window as any).dlowDesktop = {
      invoke: async (name: string) => {
        calls.push(name);
        if (name === 'get_snapshot') return snapshot;
        if (name === 'get_update_status') return updateStatus;
        if (name === 'download_update') {
          if (updateStatus.mode === 'manual-download') return updateStatus;
          updateStatus = {
            ...updateStatus,
            phase: 'downloading',
            downloaded: 42 * 1048576,
            total: 100 * 1048576,
          };
          emit('app-update', updateStatus);
          return updateStatus;
        }
        if (name === 'install_update') {
          updateStatus = { ...updateStatus, phase: 'installing' };
          emit('app-update', updateStatus);
          return updateStatus;
        }
        return null;
      },
      on: (name: string, listener: (payload: any) => void) => {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name)!.add(listener);
        return () => listeners.get(name)?.delete(listener);
      },
    };
  }, state);

  await page.goto(`http://127.0.0.1:${address.port}/`);
  await page.locator('.topbar').waitFor();

  // Hidden while idle.
  assert.equal(await page.locator('.update-pill').count(), 0);

  // Emitting available shows green Update pill without triggering download.
  await page.evaluate(() => {
    (window as any).__emitUpdate({
      phase: 'available',
      currentVersion: '0.4.0',
      version: '0.5.0',
      notes: '1. 支持 CNB 增量下载\n2. 顶部绿色更新提示',
      downloaded: 0,
      total: null,
      error: null,
      mode: 'auto',
    });
  });

  const pill = page.locator('.update-pill');
  await pill.waitFor();
  assert.equal((await pill.textContent())?.trim(), '更新');
  const callsBeforeClick = await page.evaluate(() => (window as any).__updateCalls.slice());
  assert(!callsBeforeClick.includes('download_update'), 'Must not download before user clicks');

  // Click pill -> open popover -> inspect version and notes.
  await pill.click();
  const dialog = page.locator('.update-popover');
  await dialog.waitFor();
  assert((await dialog.textContent())?.includes('v0.4.0'));
  assert((await dialog.textContent())?.includes('v0.5.0'));
  assert((await dialog.textContent())?.includes('支持 CNB 增量下载'));

  await mkdir(resolve('.local/screenshots'), { recursive: true });
  await page.screenshot({ path: resolve('.local/screenshots/update-pill-zh.png') });

  // Click download -> transitions to downloading with progress percentage.
  await dialog.getByRole('button', { name: '下载更新', exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('.update-pill')?.textContent?.includes('42%'),
  );
  assert((await dialog.textContent())?.includes('42.0 MB / 100.0 MB'));

  // A user-requested download failure keeps the same dialog and a usable retry.
  await page.evaluate(() => (window as any).__emitUpdate({
    phase: 'error', currentVersion: '0.4.0', version: '0.5.0', mode: 'auto', downloaded: 0,
    error: 'Cannot verify or download this update. Try again later.',
  }));
  await dialog.getByRole('alert').waitFor();
  assert.equal(await pill.count(), 1);
  await dialog.getByRole('button', { name: '重新下载', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.update-pill')?.textContent?.includes('42%'));

  // Ready state -> busy guard disables restart, idle allows restart.
  await page.evaluate(() => {
    (window as any).__setBusy(true);
    (window as any).__emitUpdate({
      phase: 'ready',
      currentVersion: '0.4.0',
      version: '0.5.0',
      notes: '1. 支持 CNB 增量下载',
      downloaded: 100 * 1048576,
      total: 100 * 1048576,
      error: null,
      mode: 'auto',
    });
  });
  const restartBtn = dialog.getByRole('button', { name: '重启并更新', exact: true });
  await restartBtn.waitFor();
  await page.waitForFunction(
    () => (document.querySelector('.update-popover .button.primary') as HTMLButtonElement)?.disabled === true,
  );
  assert.equal(await restartBtn.isDisabled(), true);

  await page.evaluate(() => (window as any).__setBusy(false));
  await page.waitForFunction(
    () => !(document.querySelector('.update-popover .button.primary') as HTMLButtonElement)?.disabled,
  );
  await restartBtn.click();
  const callsAfterInstall = await page.evaluate(() => (window as any).__updateCalls.slice());
  assert(callsAfterInstall.includes('install_update'));

  // Switch to English + manual-download (unsigned macOS) flow.
  await page.evaluate(() => {
    (window as any).__setLang('en');
    (window as any).__emitUpdate({
      phase: 'available',
      currentVersion: '0.4.0',
      version: '0.5.0',
      notes: 'macOS DMG update test',
      downloaded: 0,
      total: null,
      error: null,
      mode: 'manual-download',
      downloadUrl: 'https://cnb.cool/dlow/releases/-/releases/download/v0.5.0/DLOWAPI-0.5.0-mac-arm64.dmg',
    });
  });
  await page.waitForFunction(
    () => document.querySelector('.update-pill')?.textContent?.trim() === 'Update',
  );
  assert.equal((await pill.textContent())?.trim(), 'Update');
  const openDownloadBtn = dialog.getByRole('button', { name: 'Open download', exact: true });
  await openDownloadBtn.waitFor();
  await openDownloadBtn.click();

  await page.evaluate(() => (window as any).__emitUpdate({
    phase: 'error', currentVersion: '0.4.0', version: '0.5.0', mode: 'manual-download', downloaded: 0,
    error: 'Cannot verify or download this update. Try again later.',
  }));
  await dialog.getByRole('button', { name: 'Retry download', exact: true }).waitFor();

  console.log('Update pill UI verified: idle hidden, click-to-download, progress, busy guard, restart, bilingual manual-download.');
} finally {
  await browser.close();
  await dev.close();
}
