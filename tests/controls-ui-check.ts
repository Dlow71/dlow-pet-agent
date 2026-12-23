import { openSettings, openConversationResource } from './helpers/navigation.ts';
/** Actual renderer and controls; all provider data and saves are explicit isolated test fixtures. */
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';
import {
  getModelProviders,
  modelConfiguration,
  selectProviderModel,
} from '../apps/desktop/src/model-providers.ts';

const now = Date.now();
const provider = {
  model: 'shared-model',
  baseUrl: 'https://example.test/v1',
  hasApiKey: true,
  reasoning: 'medium',
};
const base: any = getModelProviders({ provider } as any)[0];
const config = modelConfiguration(provider as any);
const alpha = {
  ...base,
  id: 'alpha',
  name: 'Alpha service',
  hasApiKey: true,
  models: [
    { ...config, id: 'shared-model', name: 'Shared reasoner' },
    ...Array.from({ length: 18 }, (_, n) => ({
      ...config,
      id: `alpha-${n}`,
      name:
        n === 0
          ? 'An intentionally long model display name for checking menu boundaries and scrolling'
          : `Alpha model ${n}`,
    })),
  ],
};
const beta = {
  ...base,
  id: 'beta',
  name: 'Beta service',
  hasApiKey: true,
  models: [{ ...config, id: 'shared-model', name: 'Shared reasoner' }],
};
const hidden = {
  ...base,
  id: 'disabled',
  name: 'Disabled service',
  enabled: false,
  models: [{ ...config, id: 'unavailable', name: 'Hidden model' }],
};
const state: any = {
  settings: {
    provider: { ...provider, ...selectProviderModel(alpha, alpha.models[0]), hasApiKey: true },
    modelProviders: [alpha, beta, hidden],
    language: 'en',
    reducedMotion: false,
    petSize: 160,
    activeSkin: 'dlow.white-bear',
    capabilities: { local: true, browser: true, office: true, computer: false },
  },
  sessions: [
    { id: 'controls', title: '', messages: [], isDraft: true, createdAt: now, updatedAt: now },
  ],
  activeSessionId: 'controls',
  workspaces: [],
  reminders: [],
  assets: [],
  approvals: [],
  skills: [],
  run: null,
  runtime: { state: 'stopped' },
  account: {
    status: 'signed_out',
    baseUrl: 'https://example.test',
    display: { kind: 'QUOTA', symbol: '', rate: 1 },
    subscriptions: [],
  },
};
const calls: { method: string; args: any }[] = [];
let failSave = false;
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method, args: any) => {
  calls.push({ method, args });
  if (method === 'get_snapshot') return state;
  if (method === 'lease') return {};
  if (method === 'get_transcript') return [];
  if (method === 'cancel_run') {
    state.run = null;
    return null;
  }
  if (method === 'save_settings') {
    if (failSave) throw new Error('Fixture model selection rejected');
    state.settings = structuredClone(args.settings);
    return null;
  }
  throw new Error('Unexpected control fixture method: ' + method);
});
const resources = resolve('apps/desktop/resources');
const metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', metadata.executable),
  headless: true,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(await service.open());
  const picker = page.locator('.desktop-model-control > button');
  await picker.waitFor();
  const popup = page.getByRole('dialog', { name: 'Select model', exact: true });
  const filter = page.getByRole('combobox', { name: 'Search models', exact: true });
  await mkdir(resolve('.local/screenshots'), { recursive: true });
  const shot = async (name: string) =>
    page.screenshot({ path: resolve(`.local/screenshots/controls-${name}.png`) });
  const inViewport = async () => {
    // ResizeObserver and Floating UI settle after the viewport's layout frame.
    await page.waitForFunction(() => {
      const rect = document.querySelector('.model-picker')?.getBoundingClientRect();
      return (
        rect &&
        rect.x >= 11 &&
        rect.right <= innerWidth - 11 &&
        rect.y >= 11 &&
        rect.bottom <= innerHeight - 11
      );
    });
    const box = await popup.boundingBox();
    assert(box && box.x >= 11 && box.x + box.width <= (await page.evaluate(() => innerWidth)) - 11);
    assert(box.y >= 11 && box.y + box.height <= (await page.evaluate(() => innerHeight)) - 11);
    assert(await popup.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  };
  // Real icon/text alignment, including the user's largest interface-font setting.
  for (const size of [15, 18]) {
    await page.evaluate(
      (size) => document.documentElement.style.setProperty('--ui-font-size', `${size}px`),
      size,
    );
    const geometry = await page.locator('.rail-primary button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const icon = button.querySelector('svg')!.getBoundingClientRect();
        const label = button.querySelector('.rail-label')!;
        const box = label.getBoundingClientRect();
        return {
          text: label.textContent,
          delta: Math.abs(icon.y + icon.height / 2 - box.y - box.height / 2),
          scroll: label.scrollWidth,
          width: label.clientWidth,
          rect: button.getBoundingClientRect().toJSON(),
        };
      }),
    );
    assert(
      geometry.every((item) => item.delta < 1 && item.scroll <= item.width),
      `Navigation geometry at ${size}px: ${JSON.stringify(geometry)}`,
    );
  }
  await page.evaluate(() => document.documentElement.style.setProperty('--ui-font-size', '15px'));
  await shot('navigation-light');
  await picker.press('ArrowDown');
  await popup.waitFor();
  await page.waitForFunction((element) => element === document.activeElement, await filter.elementHandle());
  assert(await filter.evaluate((el) => el === document.activeElement));
  assert.equal(await popup.getByRole('option').count(), 20);
  assert.equal(await popup.getByText('Hidden model', { exact: true }).count(), 0);
  await inViewport();
  await shot('models-light');
  await filter.fill('no-such-model');
  await popup.getByText('No matching models', { exact: true }).waitFor();
  await filter.fill('');
  await page.getByRole('button', { name: 'Filter providers', exact: true }).click();
  const providerMenu = page.getByRole('dialog', { name: 'Choose provider', exact: true });
  await providerMenu.waitFor();
  assert.equal(await providerMenu.getByRole('option').count(), 3);
  const parentBounds = (await popup.boundingBox())!;
  const childBounds = (await providerMenu.boundingBox())!;
  assert(
    childBounds.x >= parentBounds.x + parentBounds.width + 4 ||
      childBounds.x + childBounds.width <= parentBounds.x - 4,
    'Provider flyout sits beside the model panel with a clear gap',
  );
  assert(childBounds.x >= 11 && childBounds.x + childBounds.width <= 1269);

  await shot('provider-chooser');
  await providerMenu.getByRole('combobox', { name: 'Search providers', exact: true }).fill('Beta');
  await providerMenu
    .getByRole('combobox', { name: 'Search providers', exact: true })
    .press('Enter');
  assert.equal(
    state.settings.provider.providerId,
    'alpha',
    'Filtering suppliers does not apply a model',
  );
  assert.equal(calls.filter((c) => c.method === 'save_settings').length, 0);
  assert.equal(
    await popup.isVisible(),
    true,
    'Selecting from the nested provider menu keeps the model panel open',
  );
  assert.equal(await popup.getByRole('option').count(), 1);
  await filter.press('Enter');
  await page.waitForFunction(
    () => !document.querySelector('.desktop-model-control > button')?.hasAttribute('disabled'),
  );
  assert.equal(
    state.settings.provider.providerId,
    'beta',
    'Same model ID selects the correct provider',
  );
  assert.equal(calls.filter((c) => c.method === 'save_settings').length, 1);
  await picker.click();
  await page.getByRole('button', { name: 'Filter providers', exact: true }).click();
  await providerMenu
    .getByRole('combobox', { name: 'Search providers', exact: true })
    .press('ArrowLeft');
  await providerMenu.waitFor({ state: 'hidden' });
  assert.equal(await popup.isVisible(), true);
  await page.getByRole('button', { name: 'Filter providers', exact: true }).click();
  await providerMenu.getByRole('option').filter({ hasText: 'All providers' }).click();
  await filter.fill('alpha-17');
  await filter.press('Enter');
  await page.waitForFunction(
    () => !document.querySelector('.desktop-model-control > button')?.hasAttribute('disabled'),
  );
  assert.equal(state.settings.provider.providerId, 'alpha');
  assert.equal(state.settings.provider.model, 'alpha-17');
  await page.waitForFunction(
    () => document.activeElement === document.querySelector('.desktop-model-control > button'),
  );
  failSave = true;
  await picker.click();
  assert.equal(await popup.getByRole('option').count(), 20, 'Recent models do not duplicate entries');
  assert.equal(await popup.locator('.model-recent').count(), 2);
  assert.match(await popup.getByRole('option').first().innerText(), /Alpha model 17/);
  await filter.fill('Beta service');
  await filter.press('Enter');
  await page
    .getByRole('alert')
    .getByText('Error: Fixture model selection rejected', { exact: true })
    .waitFor();
  assert.equal(state.settings.provider.providerId, 'alpha');
  assert.equal(state.settings.provider.model, 'alpha-17');
  failSave = false;
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  // Searching/scrolling/closing is read-only and keyboard highlight remains visible.
  const before = calls.filter((c) => c.method === 'save_settings').length;
  await picker.click();
  await filter.fill('');
  assert.match(await popup.getByRole('option').first().innerText(), /Alpha model 17/, 'A failed save cannot change recency');
  await filter.press('End');
  await page.waitForFunction(() => {
    const row = document
      .querySelector('.model-picker [data-highlighted="true"]')
      ?.getBoundingClientRect();
    const list = document.querySelector('.model-picker-list')?.getBoundingClientRect();
    return row && list && row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
  });
  await filter.press('Escape');
  assert.equal(calls.filter((c) => c.method === 'save_settings').length, before);
  for (const palette of ['monochrome', 'blue']) {
    for (const dark of [false, true]) {
      await page.evaluate(
        ({ palette, dark }) => {
          document.documentElement.dataset.palette = palette;
          document.documentElement.classList.toggle('dark', dark);
        },
        { palette, dark },
      );
      await picker.click();
      await popup.waitFor();
      await inViewport();
      await shot(`models-${palette}-${dark ? 'dark' : 'light'}`);
      await page.keyboard.press('Escape');
    }
  }
  await picker.click();
  await page.getByRole('button', { name: 'Filter providers', exact: true }).click();
  await providerMenu.waitFor();
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  await providerMenu.waitFor({ state: 'hidden' });
  assert(
    await picker.evaluate((el) => el === document.activeElement),
    'Escape closes both panels and restores the model trigger',
  );
  // The list follows its trigger on window resize and cannot cover the screen edges.
  await picker.click();
  for (const viewport of [
    { width: 900, height: 600 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await inViewport();
  }
  await shot('models-narrow');
  await page.getByRole('button', { name: 'Filter providers', exact: true }).click();
  await providerMenu.waitFor();
  const providerBounds = (await providerMenu.boundingBox())!;
  assert(
    providerBounds.x >= 11 && providerBounds.x + providerBounds.width <= 379,
    'Narrow provider selection stays inside the model panel',
  );
  await shot('provider-chooser-narrow');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: 'Change reasoning level', exact: true }).click();
  const effort = page.getByRole('slider', { name: 'Reasoning effort', exact: true });
  await effort.waitFor();
  await effort.press('Home');
  await page.waitForFunction(() => document.querySelector('.reasoning-trigger')?.textContent?.includes('minimal'));
  assert.equal(state.settings.provider.reasoning, 'minimal', 'The first slider position keeps reasoning enabled');
  await page.getByRole('button', { name: 'Reset reasoning', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.reasoning-trigger')?.textContent?.includes('high'));
  assert.equal(state.settings.provider.reasoning, 'high', 'Reset saves high through the host boundary');
  assert.equal(await page.locator('.reasoning-content').getByText('off', { exact: true }).count(), 0);
  await shot('reasoning-dark');
  await page.keyboard.press('Escape');
  const placement = async (selector: string) =>
    page.locator(selector).evaluate((button) => {
      const box = button.getBoundingClientRect();
      const composer = button.closest('.desktop-composer')!.getBoundingClientRect();
      const icon = button.querySelector('svg')!.getBoundingClientRect();
      return {
        width: box.width,
        height: box.height,
        right: composer.right - box.right,
        bottom: composer.bottom - box.bottom,
        dx: Math.abs(icon.x + icon.width / 2 - box.x - box.width / 2),
        dy: Math.abs(icon.y + icon.height / 2 - box.y - box.height / 2),
      };
    });
  const send = await placement('.chat-composer-send');
  state.run = { id: 'other-run', sessionId: 'other-session', status: 'running' };
  service.broadcast('host-changed', {});
  await page.getByText('A task is running in another conversation.').waitFor();
  assert.equal(await page.locator('.chat-composer-stop').count(), 0);
  state.run = { id: 'fixture-running', sessionId: 'controls', status: 'running' };
  service.broadcast('host-changed', {});
  const stop = page.getByRole('button', { name: 'Stop agent', exact: true });
  await stop.waitFor();
  for (const palette of ['monochrome', 'blue']) {
    for (const dark of [false, true]) {
      await page.evaluate(
        ({ palette, dark }) => {
          document.documentElement.dataset.palette = palette;
          document.documentElement.classList.toggle('dark', dark);
        },
        { palette, dark },
      );
      const box = await placement('.chat-composer-stop');
      assert(
        box.dx < 0.5 && box.dy < 0.5,
        `Stop icon is optically centered: ${JSON.stringify(box)}`,
      );
      assert.equal(box.width, send.width);
      assert.equal(box.height, send.height);
      assert.equal(box.right, send.right);
      assert.equal(box.bottom, send.bottom);
      assert.equal(await stop.locator('.chat-composer-stop-label').isVisible(), false);
      await shot(`stop-${palette}-${dark ? 'dark' : 'light'}`);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const narrowStop = await placement('.chat-composer-stop');
  assert(narrowStop.dx < 0.5 && narrowStop.dy < 0.5);
  await stop.click();
  await stop.waitFor({ state: 'hidden' });
  assert.deepEqual(calls.find(c => c.method === 'cancel_run')?.args,
    { runId: 'fixture-running', sessionId: 'controls' });
  assert.equal(
    calls.filter((c) => c.method === 'cancel_run').length,
    1,
    'The actual stop action reaches the host once',
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('.side-panel-launcher').click();
  await picker.click();
  await page.getByRole('button', { name: 'Filter providers', exact: true }).click();
  await page.locator('.provider-picker-floating').waitFor({ state: 'hidden' });
  await providerMenu.waitFor();
  const panelBounds = (await page.locator('.page-chat').boundingBox())!;
  const inlineBounds = (await providerMenu.boundingBox())!;
  assert(
    inlineBounds.x >= panelBounds.x &&
      inlineBounds.x + inlineBounds.width <= panelBounds.x + panelBounds.width,
    'Provider choices stay inside chat when side tools occupy the other column',
  );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Close New tab tab', exact: true }).click();
  await openSettings(page);
  assert.equal(await page.locator('.settings-rail').count(), 0, 'Settings has one navigation pane');
  const settingsBack = page
    .locator('.settings-navigation-heading')
    .getByRole('button', { name: 'Back to workbench', exact: true });
  await settingsBack.waitFor();
  const settingsGeometry = await page.evaluate(() => {
    const nav = document.querySelector('.settings-navigation')!.getBoundingClientRect();
    const main = document.querySelector('.settings-main')!.getBoundingClientRect();
    const back = document
      .querySelector('.settings-navigation-heading .settings-return')!
      .getBoundingClientRect();
    return {
      navRight: nav.right,
      mainLeft: main.left,
      backLeft: back.left,
      backRight: back.right,
      navLeft: nav.left,
    };
  });
  assert.equal(settingsGeometry.navRight, settingsGeometry.mainLeft);
  assert(
    settingsGeometry.backLeft >= settingsGeometry.navLeft &&
      settingsGeometry.backRight < settingsGeometry.navRight,
  );
  await shot('settings-unified');
  await settingsBack.click();
  await openSettings(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open settings categories', exact: true }).click();
  await page.locator('.settings-menu-close').click();
  await page.getByRole('button', { name: 'Back to workbench', exact: true }).click();
  assert.equal(
    calls.some((c) => c.method === 'send_message'),
    false,
  );
  assert.deepEqual(errors, []);
  console.log(
    'Controls: centered navigation, long model names, provider isolation, search/keyboard, rejection rollback, bounded four-theme popovers and narrow resize passed. Explicit fixtures only.',
  );
} finally {
  await browser.close();
  await service.close();
}
