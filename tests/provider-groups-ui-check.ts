/** Built renderer; isolated fixture settings/keys. No real provider execution is simulated. */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';
import { selectProviderModel } from '../apps/desktop/src/model-providers.ts';

const now = Date.now();
const model = {
  id: 'shared',
  name: 'Shared model',
  contextWindow: 65536,
  maxTokens: 4096,
  reasoning: 'off' as const,
};
const identity = { id: crypto.randomUUID(), name: 'DLOWAPI', source: 'account' as const };
const primary = {
  id: crypto.randomUUID(),
  name: 'Primary',
  service: identity,
  accountGroup: 'primary',
  enabled: true,
  hasApiKey: true,
  keyStorage: 'system' as const,
  api: 'openai-completions' as const,
  baseUrl: 'https://example.test/v1',
  models: [model, { ...model, id: 'only-primary', name: 'Primary only' }],
};
const backup = {
  ...primary,
  id: crypto.randomUUID(),
  name: 'Backup',
  accountGroup: 'backup',
  models: [{ ...model, maxTokens: 2048 }],
};
const alternate = {
  ...primary,
  id: crypto.randomUUID(),
  name: 'Default group',
  accountGroup: undefined,
  service: { id: crypto.randomUUID(), name: 'Other service', source: 'manual' as const },
  models: [model],
};
const state: any = {
  settings: {
    provider: selectProviderModel(primary, model),
    modelProviders: [primary, backup, alternate],
    language: 'en',
    petSize: 160,
    activeSkin: 'dlow.white-bear',
    reducedMotion: true,
    capabilities: { local: true, office: true, browser: true, computer: false },
  },
  sessions: [
    { id: 'groups', title: '', isDraft: true, messages: [], createdAt: now, updatedAt: now },
  ],
  activeSessionId: 'groups',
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
const saves: any[] = [];
const refreshes: string[] = [];
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method, args: any) => {
  if (method === 'get_snapshot') return state;
  if (method === 'lease') return {};
  if (method === 'get_transcript') return [];
  if (method === 'refresh_skills') return { skills: [], diagnostics: [] };
  if (method === 'test_connection' || method === 'account_setup_agent') {
    refreshes.push(method);
    return { models: [] };
  }
  if (method === 'save_settings') {
    saves.push(structuredClone(args));
    state.settings = structuredClone(args.settings);
    for (const group of state.settings.modelProviders) {
      if (args.apiKeys?.[group.id]) group.hasApiKey = true;
    }
    service.broadcast('host-changed', {});
    return null;
  }
  throw new Error('Unexpected group fixture method: ' + method);
});
const resources = resolve('apps/desktop/resources');
const metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', metadata.executable),
  headless: true,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(await service.open());
  const picker = page.locator('.desktop-model-control > button');
  await picker.waitFor();
  assert.equal(
    await page.locator('.reasoning-trigger span').innerText(),
    'high',
    'Never expose a legacy off setting',
  );
  await picker.click();
  const popup = page.getByRole('dialog', { name: 'Select model', exact: true });
  const models = popup.getByRole('listbox', { name: 'Models' });
  assert.equal(
    await models.getByRole('option').count(),
    4,
    'All providers and routes are initially searchable',
  );
  await popup.getByRole('combobox', { name: 'Search models' }).fill('backup');
  assert.equal(await models.getByRole('option').count(), 1);
  await popup.getByRole('combobox', { name: 'Search models' }).fill('');
  await popup.getByRole('button', { name: 'Filter providers', exact: true }).click();
  const providers = page.getByRole('dialog', { name: 'Choose provider', exact: true });
  assert.equal(
    await providers.getByRole('option').count(),
    3,
    'All providers plus two services, not one row per key',
  );
  assert.equal(await providers.getByRole('option').filter({ hasText: 'DLOWAPI' }).count(), 1);
  await providers.getByRole('option').filter({ hasText: 'DLOWAPI' }).click();
  const group = popup.getByRole('combobox', { name: 'Filter groups', exact: true });
  assert.equal(await group.inputValue(), '*');
  assert.equal(await models.getByRole('option').count(), 3);
  await group.selectOption({ label: 'Backup' });
  assert.equal(saves.length, 0, 'Filtering a group cannot change the active route');
  assert.equal(await models.getByRole('option').count(), 1);
  await models.getByRole('option').click();
  await popup.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    () => !document.querySelector('.desktop-model-control > button')?.hasAttribute('disabled'),
  );
  assert.equal((await picker.innerText()).trim(), 'Shared model');
  assert(!((await picker.getAttribute('title')) ?? '').includes('Backup'));
  assert.equal(
    state.settings.provider.providerId,
    backup.id,
    'Same model name must select the exact group route',
  );
  assert.equal(
    state.settings.provider.maxTokens,
    2048,
    'The chosen group owns its own model configuration',
  );
  assert.equal(saves.length, 1);
  await page.getByRole('button', { name: 'More tools', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Model service', exact: true }).click();
  assert.equal(await page.locator('.provider-item').count(), 2);
  assert.equal(await page.getByRole('tab', { name: 'Primary', exact: false }).count(), 1);
  const tabs = page.getByRole('tablist', { name: 'Connection groups', exact: true });
  await tabs.getByRole('tab').filter({ hasText: 'Backup' }).focus();
  await page.keyboard.press('ArrowLeft');
  assert(
    await tabs
      .getByRole('tab')
      .filter({ hasText: 'Primary' })
      .evaluate((el) => el === document.activeElement),
  );
  await page.locator('.provider-model-row').filter({ hasText: 'Primary only' }).click();
  await page.keyboard.press('Tab');
  await tabs.getByRole('tab').filter({ hasText: 'Backup' }).click();
  assert.equal(
    await page.getByRole('textbox', { name: 'Model ID', exact: true }).inputValue(),
    'shared',
    'Switching from a longer model list resets the model editor',
  );
  assert(
    await page.getByRole('textbox', { name: 'Group name', exact: true }).isDisabled(),
    'Account group identities stay server managed',
  );
  const enableImages = page.getByRole('button', { name: 'Enable image input for all models in this group', exact: true });
  await enableImages.click();
  await enableImages.waitFor({ state: 'hidden' });
  await page.getByRole('textbox', { name: 'Provider name', exact: true }).fill('My gateway');
  await page.getByRole('button', { name: 'Add group', exact: true }).click();
  await page.getByRole('textbox', { name: 'Group name', exact: true }).fill('Spare key');
  const key = page.getByRole('textbox', { name: 'API key', exact: true });
  assert.equal(await key.inputValue(), '', 'New groups must not inherit an existing key');
  assert.equal(await key.getAttribute('placeholder'), 'Enter your API key');
  await key.fill('GROUP_ONLY_FIXTURE_KEY');
  await tabs.getByRole('tab').filter({ hasText: 'Primary' }).click();
  assert.equal(await key.inputValue(), '', 'Unsaved key input belongs only to its own group');
  await tabs.getByRole('tab').filter({ hasText: 'Spare key' }).click();
  assert.equal(await key.inputValue(), 'GROUP_ONLY_FIXTURE_KEY');
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await page.getByText('All changes saved', { exact: true }).waitFor();
  const added = state.settings.modelProviders.find((group: any) => group.name === 'Spare key');
  assert(added && added.id !== primary.id && added.id !== backup.id);
  assert.equal(state.settings.provider.vision, true);
  assert(state.settings.modelProviders.find((p: any) => p.id === backup.id).models.every((m: any) => m.vision));
  assert(state.settings.modelProviders.find((p: any) => p.id === primary.id).models.every((m: any) => !m.vision));
  assert.equal(
    state.settings.modelProviders.filter((group: any) => group.service.id === identity.id).length,
    3,
  );
  assert(
    state.settings.modelProviders
      .filter((group: any) => group.service.id === identity.id)
      .every((group: any) => group.service.name === 'My gateway'),
  );
  assert.deepEqual(Object.keys(saves.at(-1).apiKeys), [added.id]);
  assert(!JSON.stringify(saves.at(-1).settings).includes('GROUP_ONLY_FIXTURE_KEY'));
  assert.equal(
    state.settings.provider.providerId,
    backup.id,
    'Editing groups must retain the active route',
  );
  await mkdir(resolve('.local/screenshots'), { recursive: true });
  await page.screenshot({ path: resolve('.local/screenshots/provider-groups-light.png') });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.screenshot({ path: resolve('.local/screenshots/provider-groups-dark.png') });
  // Reorganizing a connection keeps its route ID and credentials intact.
  await page.getByRole('combobox', { name: 'Belongs to provider', exact: true }).click();
  await page
    .getByRole('listbox', { name: 'Belongs to provider', exact: true })
    .getByRole('option')
    .filter({ hasText: 'Other service' })
    .click();
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await page.getByText('All changes saved', { exact: true }).waitFor();
  assert.equal(
    state.settings.modelProviders.find((group: any) => group.id === added.id).service.id,
    alternate.service.id,
  );
  assert.deepEqual(saves.at(-1).apiKeys, {}, 'Moving a group cannot copy its key');
  await page.getByRole('button', { name: 'Remove group', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove group', exact: true }).click();
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await page.getByText('All changes saved', { exact: true }).waitFor();
  assert(!state.settings.modelProviders.some((group: any) => group.id === added.id));
  assert.equal(state.settings.provider.providerId, backup.id);
  state.settings.language = 'zh';
  service.broadcast('host-changed', {});
  await page.setViewportSize({ width: 560, height: 900 });
  await page.getByRole('tablist', { name: '连接分组', exact: true }).waitFor();
  await page.locator('.provider-detail-heading').scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve('.local/screenshots/provider-groups-zh-narrow.png') });
  assert(
    await page.locator('.model-management').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    'Groups must fit narrow settings panels',
  );
  await page.getByRole('button', { name: '返回工作台', exact: true }).click();
  await picker.click();
  await page.getByRole('button', { name: '筛选供应商' }).click();
  await page.getByRole('option').filter({ hasText: 'My gateway' }).click();
  await page.getByRole('combobox', { name: '筛选分组', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  for (const single of [
    { ...primary, name: 'Universal key', accountGroup: '@universal' },
    { ...alternate, name: 'DeepSeek', service: undefined },
  ]) {
    state.settings.provider = selectProviderModel(single, model);
    state.settings.modelProviders = [single];
    service.broadcast('host-changed', {});
    await page.waitForFunction(
      (name) =>
        document
          .querySelector('.desktop-model-control > button')
          ?.getAttribute('title')
          ?.startsWith(name),
      single.service?.name ?? single.name,
    );
    await picker.click();
    await page.locator('.model-picker-list').waitFor();
    assert.equal(await page.locator('.model-provider-trigger,.model-group-filter').count(), 0);
    assert.equal(await picker.innerText(), 'Shared model');
    await page.locator('.model-picker footer button').first().click();
    await page.keyboard.press('Escape');
  }
  assert.deepEqual(refreshes, ['account_setup_agent', 'test_connection']);
  // A migrated account may retain an empty user-created connection with a
  // duplicate catalogue. It must stay editable without crowding the picker.
  const universal = {
    ...primary,
    accountGroup: '@universal',
    name: 'Universal key',
    models: Array.from({ length: 35 }, (_, i) => ({ ...model, id: 'gpt-' + i, name: 'gpt-' + i })),
  };
  const stale = {
    ...backup,
    hasApiKey: false,
    accountGroup: undefined,
    models: universal.models.slice(0, 5),
  };
  const direct = { ...alternate, name: 'DeepSeek', service: undefined };
  state.settings.provider = selectProviderModel(universal, universal.models[0]);
  state.settings.modelProviders = [stale, universal, direct];
  service.broadcast('host-changed', {});
  await page.waitForFunction(
    () => document.querySelector('.desktop-model-control > button')?.textContent === 'gpt-0',
  );
  await picker.click();
  const compactPicker = page.locator('.model-picker');
  await compactPicker.waitFor();
  assert.equal(await compactPicker.locator('[role=option]').count(), 36);
  assert.equal(await compactPicker.locator('.model-group-filter, [role=slider]').count(), 0);
  const metrics = await compactPicker.evaluate((el) => {
    const search = el.querySelector('.model-picker-search')!.getBoundingClientRect();
    const filter = el.querySelector('.model-provider-trigger')!.getBoundingClientRect();
    return {
      height: el.getBoundingClientRect().height,
      aligned: Math.abs(search.top - filter.top) < 2,
    };
  });
  assert(metrics.height <= 404 && metrics.aligned, JSON.stringify(metrics));
  assert.equal(state.settings.modelProviders.length, 3);
  assert.deepEqual(errors, []);
  console.log('Provider/group/model hierarchy and independent key selection verified.');
} finally {
  await browser.close();
  await service.close();
}
