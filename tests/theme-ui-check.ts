/** Real renderer with explicit account/settings fixtures. No authentication or model calls. */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { WorkbenchServer } from './helpers/ui-server.ts';
import { openSettings } from './helpers/navigation.ts';

const now = Date.now();
const signedOut = {
  status: 'signed_out',
  baseUrl: 'https://example.test',
  display: { kind: 'QUOTA', symbol: '', rate: 1 },
  subscriptions: [],
};
const signedIn = {
  ...signedOut,
  status: 'signed_in',
  fetchedAt: now,
  user: { id: 42, username: 'Example account', displayName: 'Example account' },
  wallet: { remainingQuota: 125000 },
  subscriptions: [
    {
      id: 'active',
      title: 'Monthly plan',
      status: 'active',
      totalQuota: 100000,
      remainingQuota: 60000,
      remainingPercent: 60,
      endsAt: now + 86400000,
    },
    {
      id: 'expired',
      title: 'Previous plan',
      status: 'expired',
      totalQuota: 100000,
      remainingQuota: 12000,
      remainingPercent: 12,
      endsAt: now - 86400000,
    },
  ],
};
const state: any = {
  appVersion: '0.5.0',
  settings: {
    provider: {
      baseUrl: 'https://example.test/v1',
      model: 'fixture-model',
      hasApiKey: true,
      reasoning: 'off',
    },
    language: 'en',
    petSize: 160,
    reducedMotion: true,
    activeSkin: 'dlow.white-bear',
    capabilities: { office: true, browser: true, local: true, computer: false },
  },
  sessions: [
    { id: 'fixture', title: '', isDraft: true, messages: [], createdAt: now, updatedAt: now },
  ],
  activeSessionId: 'fixture',
  workspaces: [],
  archivedSessions: [],
  reminders: [],
  runtime: { state: 'stopped' },
  run: null,
  assets: [],
  approvals: [],
  skills: [],
  account: signedOut,
};
const calls: string[] = [];
let finishSave: (() => void) | undefined;
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method, args: any) => {
  calls.push(method);
  if (method === 'get_snapshot') return state;
  if (method === 'get_transcript') return [];
  if (method === 'lease') return {};
  if (method === 'save_settings') {
    await new Promise<void>((done) => {
      finishSave = done;
    });
    state.settings = structuredClone(args.settings);
    return null;
  }
  throw new Error('Unexpected theme fixture call: ' + method);
});
const resources = resolve('apps/desktop/resources');
const info = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', info.executable),
  headless: true,
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 960 },
  reducedMotion: 'reduce',
  colorScheme: 'light',
});
const page = await context.newPage();
page.setDefaultTimeout(6000);
const errors: string[] = [];
page.on('pageerror', (error) => errors.push(error.message));
const evidence = resolve('.local/theme-review');
await mkdir(evidence, { recursive: true });

async function settled() {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    ),
  );
}
async function readable(selector: string) {
  await settled();
  const variant = await page.evaluate(
    () => `${document.documentElement.dataset.palette}/${document.documentElement.dataset.theme}`,
  );
  const values = await page.locator(selector).evaluateAll((elements) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const rgba = (color: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].map((value, index) =>
        index === 3 ? value / 255 : value,
      );
    };
    const over = (a: number[], b: number[]) =>
      a
        .slice(0, 3)
        .map((c, i) => c * a[3] + b[i] * (1 - a[3]))
        .concat(1);
    const backgrounds = (element: Element | null): number[][] => {
      if (!element) return [[255, 255, 255, 1]];
      const style = getComputedStyle(element);
      const base = rgba(style.backgroundColor);
      const beneath =
        base[3] === 1 ? [base] : backgrounds(element.parentElement).map((bg) => over(base, bg));
      // Check both ends of real computed gradients as well as solid/transparent surfaces.
      const colors = style.backgroundImage.match(/(?:rgba?|color)\([^)]*\)/g);
      return colors?.length
        ? colors.flatMap((color) => beneath.map((bg) => over(rgba(color), bg)))
        : beneath;
    };
    const luminance = (rgb: number[]) =>
      rgb
        .slice(0, 3)
        .map((c) => {
          c /= 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        })
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    return elements
      .filter((element) => element.getClientRects().length)
      .map((element) => {
        const style = getComputedStyle(element);
        const foreground = rgba(style.color);
        const ratios = backgrounds(element).map((bg) => {
          const a = luminance(over(foreground, bg)),
            b = luminance(bg);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
        return {
          label: element.textContent?.trim().slice(0, 70) || element.getAttribute('aria-label'),
          ratio: Math.min(...ratios),
        };
      });
  });
  assert(values.length, 'Contrast checks must find rendered controls: ' + selector);
  for (const value of values)
    assert(value.ratio >= 4.5, `${variant} ${selector}: ${JSON.stringify(value)}`);
}
const category = (name: string) =>
  page.locator('.settings-navigation').getByRole('button', { name, exact: true }).click();
const mode = () => page.evaluate(() => document.documentElement.dataset.theme);

try {
  await page.goto(await service.open());
  await page.locator('.chat-input-textarea').fill('Keep my draft');
  const originalSettings = JSON.stringify(state.settings);
  await page
    .locator('.topbar')
    .getByRole('button', { name: 'Switch to dark theme', exact: true })
    .click();
  assert.equal(await mode(), 'dark');
  assert.equal(await page.locator('.chat-input-textarea').inputValue(), 'Keep my draft');
  assert.equal(await page.evaluate(() => localStorage.getItem('pi-theme')), 'dark');
  await page.reload();
  await page
    .locator('.topbar')
    .getByRole('button', { name: 'Switch to light theme', exact: true })
    .waitFor();
  assert.equal(await mode(), 'dark');
  await openSettings(page);
  for (const palette of ['Blue', 'Black & white']) {
    await category('Appearance');
    await page.getByRole('radio', { name: palette, exact: true }).check();
    for (const theme of ['light', 'dark']) {
      await category('Appearance');
      await page.getByRole('combobox', { name: 'Color theme', exact: true }).selectOption(theme);
      const prefix = `${palette === 'Blue' ? 'blue' : 'mono'}-${theme}`;
      await category('Model service');
      const save = page.locator('.provider-save-bar .button');
      assert(await save.isDisabled(), 'Unchanged settings disable save');
      await readable('.provider-save-bar .button');
      await save.hover({ force: true });
      await readable('.provider-save-bar .button');
      const name = page.getByRole('textbox', { name: 'Provider name', exact: true });
      await name.fill('Example ' + prefix);
      assert.equal(await save.isDisabled(), false);
      await readable('.provider-save-bar .button, .model-field > span, .model-field > input');
      await save.hover();
      await readable('.provider-save-bar .button');
      await save.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: 'Saving…', exact: true }).waitFor();
      await readable('.provider-save-bar .button');
      assert(finishSave, 'Saving reached the host fixture');
      finishSave();
      await page.getByRole('button', { name: 'Save settings', exact: true }).waitFor();
      await page.mouse.move(5, 5);
      await settled();
      await page.screenshot({ path: join(evidence, `${prefix}-model.png`) });
      await category('Account');
      state.account = { ...signedOut };
      service.broadcast('host-changed', {});
      await page.locator('.account-login').waitFor();
      await readable(
        '.account-signin-primary, .login-methods > button, .account-browser-signin h3, .account-browser-signin p, .account-browser-security, .account-login-note',
      );
      await settled();
      await page.screenshot({ path: join(evidence, `${prefix}-login.png`) });
      await page.getByRole('button', { name: 'Password login', exact: true }).click();
      await readable('.account-login .field, .account-login input');
      await page.getByRole('button', { name: 'Account access token', exact: true }).click();
      await readable('.account-login .field, .account-login input');
      state.account = structuredClone(signedIn);
      service.broadcast('host-changed', {});
      await page.locator('.account-wallet').waitFor();
      await readable(
        '.wallet-label, .account-wallet strong, .account-wallet p, .account-identity small, .account-identity button, .account-avatar, .subscription-card h3, .subscription-remaining > *, .subscription-card footer, .subscription-card .soft-label',
      );
      await settled();
      await page.screenshot({ path: join(evidence, `${prefix}-account.png`) });
    }
  }
  await category('Appearance');
  await page.getByRole('combobox', { name: 'Color theme', exact: true }).selectOption('auto');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page
    .locator('.settings-toolbar')
    .getByRole('button', { name: 'Switch to light theme', exact: true })
    .waitFor();
  await page.emulateMedia({ colorScheme: 'light' });
  await page
    .locator('.settings-toolbar')
    .getByRole('button', { name: 'Switch to dark theme', exact: true })
    .waitFor();
  await page.locator('.settings-toolbar .theme-toggle').focus();
  await page.keyboard.press('Enter');
  assert.equal(await mode(), 'dark');
  assert.equal(
    await page.getByRole('combobox', { name: 'Color theme', exact: true }).inputValue(),
    'dark',
  );
  const settingsBeforeToggle = JSON.stringify(state.settings);
  await category('Account');
  for (const width of [390, 760, 1280]) {
    await page.setViewportSize({ width, height: 960 });
    await page.locator('.settings-toolbar .theme-toggle').click();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const button = await page.locator('.settings-toolbar .theme-toggle').boundingBox();
    assert(button && button.x >= 0 && button.x + button.width <= width);
    if (width <= 760) {
      const signOut = await page.locator('.account-identity > button').boundingBox();
      assert(
        signOut && signOut.height <= 38,
        'Sign out stays on one readable line in narrow windows',
      );
      const identity = await page.locator('.account-identity > strong').boundingBox();
      assert(
        identity && identity.height <= 42,
        'The account name keeps enough space in narrow windows',
      );
    }
    await readable('.account-wallet strong, .wallet-label');
  }
  // Native chrome metadata exercises hit testing underneath the draggable title area.
  for (const platform of ['win', 'mac']) {
    await page.setViewportSize({ width: 1280, height: 960 });
    await page.evaluate((platform) => {
      document.documentElement.dataset.nativeChrome = platform;
    }, platform);
    const toggle = page.locator('.settings-toolbar .theme-toggle');
    assert(
      await toggle.evaluate((button) => {
        const bounds = button.getBoundingClientRect();
        return (
          document
            .elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
            ?.closest('button') === button
        );
      }),
      'The native drag area must not intercept the theme control',
    );
    const before = await mode();
    await toggle.click();
    assert.notEqual(await mode(), before);
  }
  await page.evaluate(() => {
    delete document.documentElement.dataset.nativeChrome;
  });
  state.settings.language = 'zh';
  service.broadcast('host-changed', {});
  await page
    .locator('.settings-toolbar')
    .getByRole('button', { name: '切换到深色模式', exact: true })
    .waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await settled();
  await page.screenshot({ path: join(evidence, 'account-mobile-zh.png') });
  assert.equal(calls.includes('send_message'), false);
  assert.equal(calls.filter((call) => call === 'save_settings').length, 4);
  assert.equal(JSON.stringify({ ...state.settings, language: 'en' }), settingsBeforeToggle);
  assert.notEqual(
    JSON.stringify(state.settings),
    originalSettings,
    'Only the explicit model form saves changed settings',
  );
  assert.deepEqual(errors, []);
  console.log(
    'Theme UI: four variants, enabled/disabled/hover/saving contrast, account/login/subscriptions, persistence, system changes, keyboard, drafts and Chinese narrow layout passed. Explicit fixtures only.',
  );
} finally {
  finishSave?.();
  await browser.close();
  await service.close();
}
