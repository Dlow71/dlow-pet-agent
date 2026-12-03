/** Runs from the new-api Go httptest server; no production account or credentials. */
import { Account } from '../../apps/desktop/electron/account';
import { chromium } from 'playwright-core';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '../../../..');
const base = process.argv[2];
const resources = join(root, 'apps/desktop/resources');
const info = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const secrets = new Map<string, string>();
const account = new Account({
  read: async (key) => secrets.get(key) ?? null,
  save: async (key, value) => {
    secrets.set(key, value);
  },
  remove: async (key) => {
    secrets.delete(key);
  },
});
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', info.executable),
  headless: true,
});
const page = await browser.newPage();
try {
  const context = page.context();
  page.setDefaultTimeout(15000);
  const login = await page.goto(base + '/test-login');
  const user = (await login!.json()).data;
  await context.addInitScript((user) => {
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('uid', String(user.id));
    if (!localStorage.getItem('i18nextLng')) localStorage.setItem('i18nextLng', 'en');
  }, user);
  const evidence = join(root, '.local/browser-login-20261202');
  await mkdir(evidence, { recursive: true });
  for (const language of ['en', 'zh'] as const) {
    let connected!: () => void;
    const completed = new Promise<void>((resolve) => {
      connected = resolve;
    });
    await account.browserLogin(
      base,
      async (url) => {
        await page.setViewportSize(
          language === 'en' ? { width: 1440, height: 1000 } : { width: 390, height: 844 },
        );
        await page.goto(url);
      },
      () => {},
      async () => connected(),
    );
    if (language === 'zh') {
      await page.evaluate(() => localStorage.setItem('i18nextLng', 'zh'));
      await page.reload();
    }
    const button = page.getByRole('button', {
      name: language === 'en' ? 'Connect DLOWAPI Desktop' : '连接 DLOWAPI 桌面端',
      exact: true,
    });
    await button.waitFor();
    assert(await page.getByText('DLOWAPI Test', { exact: true }).isVisible());
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await page.screenshot({
      path: join(evidence, `browser-consent-${language}.png`),
      fullPage: true,
    });
    await button.click();
    await completed;
    assert.equal(account.view.status, 'signed_in');
    assert.equal(account.view.user?.id, 703);
    assert(secrets.has('newapi-account'));
    assert(!JSON.stringify(account.view).includes('session='));
    await page.getByText('You’re connected · 登录成功', { exact: true }).waitFor();
    await account.logout();
  }
  console.log(
    JSON.stringify({
      passed: true,
      checks: [
        'real-Go-handlers-and-SQLite',
        'real-built-browser-consent',
        'existing-browser-session',
        'PKCE-private-session-exchange',
        'English-and-Chinese',
        '390px-layout',
      ],
    }),
  );
} catch (error) {
  await page.screenshot({
    path: join(root, '.local/browser-login-20261202/consent-failed.png'),
    fullPage: true,
  });
  console.error(
    'Consent page:',
    new URL(page.url()).pathname,
    (await page.locator('body').innerText()).slice(0, 1800),
  );
  throw error;
} finally {
  account.cancelBrowserLogin();
  await browser.close();
}
