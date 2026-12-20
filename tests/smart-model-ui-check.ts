/** Built product UI against a test Host; no real credentials or model successes are simulated. */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';
import { openSettings } from './helpers/navigation.ts';
import { resolveModelRules } from '../packages/contracts/src/model-rules.ts';
import { selectProviderModel } from '../apps/desktop/src/model-providers.ts';

const now = Date.now();
const initial: any = {
  id: 'legacy',
  name: 'Existing provider',
  enabled: true,
  baseUrl: 'https://existing.test/v1',
  api: 'openai-completions',
  keyStorage: 'system',
  hasApiKey: true,
  models: [{ id: 'existing-model', reasoning: 'high' }],
};
const state: any = {
  settings: {
    provider: selectProviderModel(initial, initial.models[0]),
    modelProviders: [initial],
    language: 'en',
    petSize: 160,
    reducedMotion: false,
    activeSkin: 'dlow.white-bear',
    capabilities: { office: true, browser: true, local: true },
  },
  sessions: [{ id: 'session', title: '', messages: [], createdAt: now, updatedAt: now }],
  activeSessionId: 'session',
  workspaces: [],
  reminders: [],
  runtime: { state: 'stopped' },
  run: null,
  assets: [],
  approvals: [],
  skills: [],
  account: {
    status: 'signed_out',
    baseUrl: 'https://example.test',
    display: { kind: 'QUOTA', symbol: '', rate: 1 },
    subscriptions: [],
  },
};
const resolutions: any[] = [];
const saves: any[] = [];
let hold = false;
const waiting: { args: any; finish: (value: any) => void }[] = [];
let discovery: any;
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method, args: any) => {
  if (method === 'get_snapshot') return state;
  if (method === 'lease') return {};
  if (method === 'get_transcript') return [];
  if (method === 'refresh_skills') return { skills: [], diagnostics: [] };
  if (method === 'resolve_model_config') {
    resolutions.push(args);
    if (hold) return new Promise((finish) => waiting.push({ args, finish }));
    const { optionMaps: _, ...result } = resolveModelRules(args);
    return result;
  }
  if (method === 'test_connection') {
    discovery = structuredClone(args);
    return { models: ['glm-5.2', 'gpt-5.2'] };
  }
  if (method === 'save_settings') {
    saves.push(structuredClone(args));
    state.settings = structuredClone(args.settings);
    service.broadcast('host-changed', {});
    return null;
  }
  throw new Error('Unexpected smart UI fixture method: ' + method);
});
const resources = resolve('apps/desktop/resources');
const metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', metadata.executable),
  headless: true,
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1040 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(await service.open());
  await openSettings(page);
  await page.getByRole('button', { name: 'Model service', exact: true }).click();
  await page.getByRole('button', { name: 'Add provider', exact: true }).first().click();
  const gallery = page.getByRole('dialog', { name: 'Add provider', exact: true });
  await gallery.getByRole('searchbox', { name: 'Search providers', exact: true }).fill('Z.ai');
  assert(
    (await gallery.locator('.provider-preset').count()) > 0,
    'Upstream provider templates should be searchable',
  );
  await gallery.getByRole('searchbox').fill('Custom');
  await gallery
    .getByRole('button', { name: /Custom provider Connect any compatible service/ })
    .click();
  await gallery.waitFor({ state: 'hidden' });
  await page
    .getByRole('textbox', { name: 'Base URL', exact: true })
    .fill('https://example.test/v1');
  await page.getByRole('textbox', { name: 'API key', exact: true }).fill('SMART_UI_FIXTURE_KEY');
  assert.equal(
    await page.getByRole('textbox', { name: 'API key', exact: true }).inputValue(),
    'SMART_UI_FIXTURE_KEY',
  );
  assert.equal(
    await page.getByRole('textbox', { name: 'Base URL', exact: true }).inputValue(),
    'https://example.test/v1',
  );
  await page.getByRole('button', { name: 'Fetch models', exact: true }).click();
  await page.getByRole('button', { name: 'glm-5.2', exact: true }).click();
  assert.equal(saves.length, 0, 'A new provider must discover models without saving first');
  assert.equal(discovery.apiKey, 'SMART_UI_FIXTURE_KEY');
  assert.equal(discovery.provider.baseUrl, 'https://example.test/v1');
  const dialog = page.getByRole('dialog', { name: 'Add model', exact: true });
  const modelId = dialog.getByRole('textbox', { name: 'Model ID', exact: true });
  const limit = dialog.getByRole('spinbutton', { name: 'Maximum output tokens', exact: true });
  await limit.fill('4096');
  await dialog.getByText('Smart defaults matched', { exact: true }).waitFor();
  assert.equal(
    await limit.inputValue(),
    '4096',
    'An idle resolution cannot overwrite a leaf edited while waiting',
  );
  assert.equal(
    await dialog
      .getByRole('spinbutton', { name: 'Context window (tokens)', exact: true })
      .inputValue(),
    '1000000',
  );
  const smart = dialog.getByRole('checkbox', { name: 'Smart configuration', exact: true });
  await smart.uncheck();
  await modelId.fill('gpt-6-astra');
  await limit.fill('5000');
  const manualCount = resolutions.length;
  await page.waitForTimeout(1300);
  assert.equal(resolutions.length, manualCount, 'Fixed mode must not fetch new defaults');
  await smart.check();
  await dialog.getByText('Smart defaults matched', { exact: true }).waitFor();
  assert.equal(
    await limit.inputValue(),
    '5000',
    'Returning to smart mode preserves intentional edits',
  );
  hold = true;
  await modelId.fill('glm-5.2');
  await page.waitForTimeout(1300);
  assert.equal(waiting.length, 1);
  await modelId.fill('gpt-6-astra');
  await page.waitForTimeout(1300);
  assert.equal(waiting.length, 2);
  const old = waiting.shift()!;
  const latest = waiting.shift()!;
  const { optionMaps: _a, ...currentResult } = resolveModelRules(latest.args);
  latest.finish(currentResult);
  await dialog.getByText('Smart defaults matched', { exact: true }).waitFor();
  const currentContext = await dialog
    .getByRole('spinbutton', { name: 'Context window (tokens)', exact: true })
    .inputValue();
  const { optionMaps: _b, ...oldResult } = resolveModelRules(old.args);
  old.finish(oldResult);
  await page.waitForTimeout(100);
  assert.equal(
    await dialog
      .getByRole('spinbutton', { name: 'Context window (tokens)', exact: true })
      .inputValue(),
    currentContext,
    'A late response cannot overwrite the newer model',
  );
  hold = false;
  await dialog.getByRole('button', { name: 'Restore defaults', exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLInputElement>(
        '[role="dialog"] input[aria-label="Maximum output tokens"]',
      )?.value !== '5000',
  );
  await mkdir(resolve('.local/screenshots'), { recursive: true });
  await page.screenshot({ path: resolve('.local/screenshots/smart-model-light.png') });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.screenshot({ path: resolve('.local/screenshots/smart-model-dark.png') });
  state.settings.language = 'zh';
  service.broadcast('host-changed', {});
  await page.setViewportSize({ width: 560, height: 1000 });
  await page.getByRole('checkbox', { name: '智能配置', exact: true }).waitFor();
  const narrow = page.getByRole('dialog', { name: '添加模型', exact: true });
  assert(
    await narrow.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    'The Chinese model form fits a narrow window',
  );
  await page.screenshot({ path: resolve('.local/screenshots/smart-model-zh-narrow.png') });
  state.settings.language = 'en';
  service.broadcast('host-changed', {});
  await page.setViewportSize({ width: 1440, height: 1040 });
  await dialog.getByRole('button', { name: 'Save model', exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Save model', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Use this model', exact: true }).click();
  await page.getByText('All changes saved', { exact: true }).waitFor();
  assert.equal(state.settings.provider.model, 'gpt-6-astra');
  assert.equal(state.settings.provider.configurationMode, 'smart');
  assert.deepEqual(state.settings.provider.overrides, {});
  assert(!JSON.stringify(saves.at(-1).settings).includes('SMART_UI_FIXTURE_KEY'));
  await page.getByRole('button', { name: 'Back to workbench', exact: true }).click();
  await page.locator('.desktop-model-control > button').click();
  const menu = page.getByRole('dialog', { name: 'Select model', exact: true });
  assert.equal(await menu.getByRole('slider').count(), 0);
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === 'Search models',
  );
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  await page.getByRole('button', {name:'Change reasoning level'}).click();
  const effort = page.getByRole('dialog', { name: 'Reasoning effort', exact: true });
  const slider = effort.getByRole('slider');
  await slider.focus();
  await page.keyboard.press('Home');
  await page.waitForFunction(
    () =>
      document
        .querySelector<HTMLInputElement>('.reasoning-track input')
        ?.getAttribute('aria-valuenow') === '0',
  );
  await page.waitForTimeout(200);
  assert(await effort.isVisible(), 'Changing reasoning keeps the separate popover open');
  assert(
    await slider.evaluate((el) => el === document.activeElement),
    'The actual range node retains focus after the Host update',
  );
  await page.keyboard.press('End');
  await page.waitForTimeout(300);
  await page.screenshot({ path: resolve('.local/screenshots/smart-model-picker-dark.png') });
  await page.mouse.click(1200, 200);
  await effort.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  console.log(
    'Smart model defaults, explicit overrides, stale results, draft discovery and independent model and effort menus verified.',
  );
} finally {
  await browser.close();
  await service.close();
}
