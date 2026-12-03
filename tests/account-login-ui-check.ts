/** Renderer fixtures test choices and failure states; real auth is covered separately. */
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';

const now = Date.now();
const signedOut = () => ({
  status: 'signed_out',
  baseUrl: 'https://www.dlowapi.me',
  display: { kind: 'QUOTA', symbol: '', rate: 1 },
  subscriptions: [],
});
const state: any = {
  settings: {
    provider: {
      baseUrl: 'https://example.test/v1',
      model: 'fixture-model',
      hasApiKey: false,
      enabled: false,
      reasoning: 'off',
    },
    language: 'en',
    petSize: 160,
    activeSkin: 'dlow.white-bear',
    capabilities: { office: true, browser: true, local: true },
  },
  sessions: [{ id: 'fixture-session', title: '', messages: [], createdAt: now, updatedAt: now }],
  activeSessionId: 'fixture-session',
  workspaces: [],
  archivedSessions: [],
  reminders: [],
  runtime: { state: 'stopped' },
  run: null,
  assets: [],
  approvals: [],
  skills: [],
  account: signedOut(),
};
let supported = false,
  starts = 0,
  passwords = 0,
  cancellations = 0,
  verifications = 0;
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method, args: any) => {
  if (method === 'get_snapshot') return state;
  if (method === 'get_transcript') return [];
  if (method === 'lease') return {};
  if (method === 'account_browser_login') {
    starts++;
    state.account.browserLogin = supported
      ? { phase: 'waiting', expiresAt: Date.now() + 300000 }
      : {
          phase: 'error',
          error: 'Browser sign-in is unavailable on this server. Use password login.',
        };
    return state.account;
  }
  if (method === 'account_browser_cancel') {
    cancellations++;
    delete state.account.browserLogin;
    return;
  }
  if (method === 'account_login') {
    passwords++;
    assert.equal(args.username, 'fixture-user');
    assert.equal(args.password, 'fixture-password');
    state.account = { ...signedOut(), status: 'needs_2fa' };
    return state.account;
  }
  if (method === 'account_verify') {
    verifications++;
    assert.equal(args.code, '123456');
    state.account = signedOut();
    return state.account;
  }
  throw Error('Unexpected account UI fixture command ' + method);
});
const resources = resolve('apps/desktop/resources');
const info = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', info.executable),
  headless: true,
});
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(await service.open());
  await page.locator('.welcome-connect-cta').click();
  const panel = page.locator('.account-login');
  await panel.getByRole('button', { name: 'Continue with DLOWAPI', exact: true }).waitFor();
  assert.equal(
    await panel.getByLabel('Username', { exact: true }).count(),
    0,
    'Browser sign-in is the default',
  );
  const evidence = resolve('.local/browser-login-20261202');
  await mkdir(evidence, { recursive: true });
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
    .map(animation => animation.finished.catch(() => {}))));
  const primaryBounds = await panel.getByRole('button', { name: 'Continue with DLOWAPI', exact: true }).boundingBox();
  assert(primaryBounds && primaryBounds.y + primaryBounds.height <= 800, 'Primary browser sign-in fits the first desktop screen');
  await page.screenshot({ path: join(evidence, 'desktop-login-en.png') });
  await panel.getByRole('button', { name: 'Continue with DLOWAPI', exact: true }).click();
  await panel.getByLabel('Username', { exact: true }).waitFor();
  assert.equal(starts, 1);
  await panel
    .getByRole('alert')
    .getByText('Browser sign-in is unavailable on this server. Use password login.')
    .waitFor();
  await panel.getByLabel('Username', { exact: true }).fill('fixture-user');
  await panel.getByLabel('Password', { exact: true }).fill('fixture-password');
  await panel.getByRole('button', { name: 'Sign in', exact: true }).click();
  await panel.getByLabel('Verification or recovery code', { exact: true }).fill('123456');
  await panel.getByRole('button', { name: 'Verify', exact: true }).click();
  await panel.getByRole('button', { name: 'Browser login', exact: true }).waitFor();
  assert.equal(passwords, 1);
  assert.equal(verifications, 1);
  supported = true;
  await panel.getByRole('button', { name: 'Browser login', exact: true }).click();
  await panel.getByRole('button', { name: 'Continue with DLOWAPI', exact: true }).click();
  await panel.getByRole('button', { name: 'Waiting for your browser…', exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Password login', exact: true }).click();
  await panel.getByLabel('Username', { exact: true }).waitFor();
  assert.equal(cancellations, 1, 'Choosing a different method cancels the pending browser attempt');
  await panel.getByRole('button', { name: 'Account access token', exact: true }).click();
  await panel.getByLabel('User ID', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Browser login', exact: true }).click();
  state.settings.language = 'zh';
  service.broadcast('host-changed', {});
  await panel.getByRole('button', { name: '通过 DLOWAPI 登录', exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: join(evidence, 'desktop-login-zh-mobile.png'), fullPage: true });
  assert.deepEqual(errors, []);
  console.log(
    'Account UI verified: browser default, honest legacy fallback, password/2FA/token choices, cancellation and Chinese 390px layout. Explicit UI fixtures; no simulated login success.',
  );
} finally {
  await browser.close();
  await service.close();
}
