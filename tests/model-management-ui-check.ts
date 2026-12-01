/** Real built desktop UI. Host data below is a fixture; no real credential or model success is simulated. */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';
import {
  getModelProviders,
  modelConfiguration,
  selectProviderModel,
} from '../apps/desktop/src/model-providers.ts';

const now = Date.now();
const resources = resolve('apps/desktop/src-tauri/resources');
const state: any = {
  settings: {
    provider: {
      baseUrl: 'https://example.test/v1',
      model: 'fixture-model',
      hasApiKey: true,
      reasoning: 'off',
    },
    language: 'en',
    petSize: 160,
    reducedMotion: false,
    activeSkin: 'dlow.white-bear',
    capabilities: { office: true, browser: true, local: true, computer: false },
  },
  sessions: [{ id: 'fixture-session', title: '', messages: [], createdAt: now, updatedAt: now }],
  activeSessionId: 'fixture-session',
  workspaces: [
    { id: 'fixture-project', name: 'Example project', root: 'C:/example', commands: false },
  ],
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
let saves = 0;
let saveRequests = 0;
let failSave = false;
let providerKeys = 0;
let holdSave = false;
let finishSave: (() => void) | undefined;
let saveStarted: (() => void) | undefined;
let holdConnections = false;
let connectionStarted: (() => void) | undefined;
const pendingConnections: { resolve: (result: { models: string[] }) => void }[] = [];
let service: WorkbenchServer;
service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method, args: any) => {
  if (method === 'get_snapshot') return state;
  if (method === 'get_transcript') return [];
  if (method === 'refresh_skills') return { skills: [], diagnostics: [] };
  if (method === 'save_settings') {
    saveRequests++;
    if (failSave) throw new Error('Fixture settings write failed');
    if (holdSave) await new Promise<void>((resolve) => {
      finishSave = resolve;
      saveStarted?.();
    });
    assert(!JSON.stringify(args.settings).includes('fixture-provider-key'));
    state.settings = structuredClone(args.settings);
    state.settings.modelProviders = getModelProviders(state.settings).map((p) => ({
      ...p,
      hasApiKey: p.hasApiKey || !!args.apiKeys?.[p.id],
    }));
    for (const p of state.settings.modelProviders)
      if (p.id === (state.settings.provider.providerId ?? 'legacy')) {
        const i = p.models.findIndex((m) => m.id === state.settings.provider.model);
        const config = modelConfiguration(state.settings.provider);
        if (i < 0) p.models.push(config);
        else p.models[i] = { ...p.models[i], ...config };
        state.settings.provider.hasApiKey = p.hasApiKey;
      }
    providerKeys += Object.values(args.apiKeys ?? {}).filter(Boolean).length;
    saves++;
    service.broadcast('host-changed', {});
    return null;
  }
  if (method === 'test_connection') {
    if (holdConnections) return new Promise((resolve) => {
      pendingConnections.push({ resolve });
      connectionStarted?.();
    });
    return { models: ['fixture-vision', 'fixture-reasoner'] };
  }
  if (method === 'create_session') {
    const id =
      state.sessions.find(
        (s: any) => s.isDraft && (s.workspace?.id ?? null) === (args.workspaceId ?? null),
      )?.id ?? crypto.randomUUID();
    if (!state.sessions.some((s: any) => s.id === id))
      state.sessions.unshift({
        id,
        isDraft: true,
        title: '',
        messages: [],
        createdAt: now,
        updatedAt: now,
        workspace: state.workspaces.find((w: any) => w.id === args.workspaceId) ?? null,
      });
    state.activeSessionId = id;
    service.broadcast('host-changed', {});
    return id;
  }
  if (method === 'send_message') {
    const session = state.sessions.find((s: any) => s.id === args.sessionId);
    session.isDraft = false;
    session.title = args.message;
    session.messages.push({
      id: crypto.randomUUID(),
      role: 'user',
      text: args.message,
      status: 'complete',
      createdAt: Date.now(),
    });
    service.broadcast('host-changed', {});
    return { id: args.requestId, sessionId: session.id, status: 'completed' };
  }
  if (method === 'select_session') {
    state.activeSessionId = args.id;
    return null;
  }
  if (method === 'delete_session') {
    state.sessions = state.sessions.filter((s: any) => s.id !== args.id);
    if (state.activeSessionId === args.id) state.activeSessionId = state.sessions[0].id;
    service.broadcast('host-changed', {});
    return null;
  }
  if (method === 'remove_workspace') {
    state.workspaces = state.workspaces.filter((w: any) => w.id !== args.id);
    for (const s of state.sessions) if (s.workspace?.id === args.id) s.workspace = null;
    service.broadcast('host-changed', {});
    return null;
  }
  if (method === 'lease') return {};
  throw new Error('Unexpected fixture command ' + method);
});
const browserInfo = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', browserInfo.executable),
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(8000);
const errors: string[] = [];
page.on('pageerror', (error) => errors.push(error.message));
const screenshot = async (name: string) => {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    ),
  );
  await mkdir(resolve('.local/screenshots'), { recursive: true });
  await page.screenshot({ path: resolve('.local/screenshots/' + name + '.png') });
};
const settleConnection = async (models: string[]) => {
  const received = page.waitForResponse((response) =>
    response.request().method() === 'POST' &&
    response.request().postDataJSON()?.method === 'test_connection',
  );
  assert(pendingConnections.length, 'A connection request must actually be pending');
  pendingConnections.shift()!.resolve({ models });
  await (await received).finished();
  await page.evaluate(() => new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  ));
};
const startConnection = async (name: string) => {
  const started = new Promise<void>((resolve) => { connectionStarted = resolve; });
  await page.getByRole('button', { name, exact: true }).click();
  await started;
  connectionStarted = undefined;
};
try {
  await page.goto(await service.open(), { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  await page.getByRole('button', { name: 'Model service', exact: true }).click();
  await page.getByRole('heading', { name: 'Model service', exact: true }).waitFor();
  await page.getByRole('textbox', { name: 'Model ID', exact: true }).fill('fixture-renamed');
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await page.waitForFunction(() =>
    document.querySelector('.provider-save-bar')?.textContent?.includes('All changes saved'),
  );
  assert.equal(state.settings.provider.model, 'fixture-renamed');
  await page.getByRole('button', { name: 'Add provider', exact: true }).first().click();
  await page.getByRole('button', { name: /DLOWAPI Your models/ }).click();
  await page
    .getByRole('dialog', { name: 'Add provider', exact: true })
    .waitFor({ state: 'hidden' });
  assert.equal(
    await page.getByRole('textbox', { name: 'Base URL', exact: true }).inputValue(),
    'https://www.dlowapi.me/v1',
  );
  await page.getByRole('textbox', { name: 'Provider name', exact: true }).fill('DLOWAPI fixture');
  await page.getByRole('textbox', { name: 'API key', exact: true }).fill('fixture-provider-key');
  const protocol = page.getByRole('combobox', { name: 'API protocol', exact: true });
  await protocol.focus();
  await page.keyboard.press('ArrowDown');
  await page.getByRole('listbox', { name: 'API protocol', exact: true }).waitFor();
  await page.keyboard.press('End');
  await page.waitForFunction(() =>
    document.querySelector('[role="option"].highlighted')?.textContent?.includes('Anthropic'),
  );
  await page.keyboard.press('Enter');
  assert(
    (await protocol.textContent())?.includes('Anthropic'),
    (await protocol.textContent()) ?? 'empty',
  );
  await protocol.click();
  await page.getByRole('option', { name: /OpenAI Chat Completions/ }).click();
  await page.getByRole('button', { name: 'Add model', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add model', exact: true });
  await dialog.getByRole('textbox', { name: 'Model ID', exact: true }).fill('fixture-reasoner');
  await dialog.getByRole('checkbox', { name: 'minimal', exact: true }).uncheck();
  await dialog.getByRole('checkbox', { name: 'medium', exact: true }).uncheck();
  await dialog.getByRole('checkbox', { name: 'xhigh', exact: true }).uncheck();
  await dialog.getByRole('checkbox', { name: 'max', exact: true }).uncheck();
  await dialog.getByRole('button', { name: 'Save model', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  holdSave = true;
  const savingStarted = new Promise<void>((resolve) => { saveStarted = resolve; });
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await page.getByRole('button', { name: 'Saving…', exact: true }).waitFor();
  await savingStarted;
  assert.equal(await page.getByRole('textbox', { name: 'Provider name', exact: true }).isDisabled(), true,
    'Settings fields must be locked while an earlier snapshot is being saved');
  assert.equal(await page.getByRole('combobox', { name: 'API protocol', exact: true }).isDisabled(), true);
  assert(finishSave, 'The settings request must actually reach the host');
  holdSave = false;
  finishSave();
  await page.waitForFunction(() =>
    document.querySelector('.provider-save-bar')?.textContent?.includes('All changes saved'),
  );
  assert.equal(state.settings.modelProviders.length, 2);
  assert.equal(providerKeys, 1);
  assert.equal(
    state.settings.provider.model,
    'fixture-renamed',
    'Saving an inactive provider must not switch the active model',
  );
  await page.getByRole('button', { name: 'Use this model', exact: true }).click();
  await page.waitForFunction(() =>
    document.querySelector('.model-use-row')?.textContent?.includes('Save and use'),
  );
  assert.equal(state.settings.provider.model, 'fixture-reasoner');
  assert.deepEqual(state.settings.provider.reasoningLevels, ['off', 'low', 'high']);
  holdConnections = true;
  await startConnection('Fetch models');
  await page.locator('.provider-item').filter({ hasText: 'Custom provider' }).click();
  await page.waitForFunction(() =>
    ![...document.querySelectorAll<HTMLButtonElement>('.provider-models-heading button')]
      .find((button) => button.textContent?.includes('Fetch models'))?.disabled,
  );
  assert.equal(await page.getByRole('button', { name: 'Fetch models', exact: true }).isEnabled(), true);
  await startConnection('Fetch models');
  await settleConnection(['old-provider-only']);
  assert.equal(await page.locator('.discovered-models').count(), 0,
    'A response from the previous provider must not populate the selected provider');
  assert.equal(await page.getByRole('button', { name: 'Fetch models', exact: true }).isDisabled(), true,
    'An old response must not clear the current provider request spinner');
  await settleConnection(['current-provider-only']);
  await page.getByRole('button', { name: 'current-provider-only', exact: true }).waitFor();
  assert.equal(await page.getByText('old-provider-only', { exact: true }).count(), 0);
  await page.locator('.provider-item').filter({ hasText: 'DLOWAPI fixture' }).click();
  await screenshot('model-management-light');
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await screenshot('model-management-dark');
  await page.getByRole('button', { name: 'Back to workbench', exact: true }).click();
  // Two profiles can use the same endpoint with different credentials and model lists.
  state.settings.modelProviders.find((p: any) => p.id === 'legacy').baseUrl = state.settings.provider.baseUrl;
  service.broadcast('host-changed', {});
  await startConnection('Refresh models');
  await page.locator('.model-selector > button').click();
  await page.getByRole('listbox').getByText('fixture-renamed', { exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.model-selector > button')?.textContent?.includes('fixture-renamed'));
  assert.equal(state.settings.provider.providerId, 'legacy');
  await settleConnection(['stale-chat-model']);
  await page.locator('.model-selector > button').click();
  assert.equal(await page.getByText('stale-chat-model', { exact: true }).count(), 0,
    'Switching profiles at the same endpoint must discard the old model response');
  await page.getByRole('listbox').getByText('fixture-reasoner', { exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.model-selector > button')?.textContent?.includes('fixture-reasoner'));
  holdConnections = false;
  const reasoning = page.getByRole('button', { name: 'Change reasoning level', exact: true });
  await reasoning.click();
  const slider = page.getByRole('slider', { name: 'Reasoning effort', exact: true });
  const panel = page.getByRole('dialog', { name: 'Reasoning effort', exact: true });
  await panel.waitFor();
  assert(await page.locator('.floating-panel').last().evaluate(el => el.scrollHeight <= el.clientHeight + 1),
    'The reasoning popover must not create a scrollbar when its content fits');
  const range = await slider.boundingBox();
  assert(range);
  const beforeDrag = saveRequests;
  holdSave = true;
  const reasoningSaveStarted = new Promise<void>(resolve => { saveStarted = resolve; });
  await page.mouse.move(range.x + 10, range.y + range.height / 2);
  await page.mouse.down();
  await page.mouse.move(range.x + 10 + (range.width - 20) * 0.36, range.y + range.height / 2, { steps: 16 });
  const dragValue = Number(await slider.inputValue());
  assert(dragValue > 0 && dragValue < 1 && dragValue !== Math.round(dragValue),
    'The thumb must follow the pointer continuously between supported levels');
  await page.waitForTimeout(350);
  assert.equal(saveRequests, beforeDrag, 'A pause during dragging must not save or interrupt the gesture');
  assert.equal(await panel.isVisible(), true);
  assert.equal(await slider.isEnabled(), true);
  await page.mouse.up();
  await reasoningSaveStarted;
  assert.equal(saveRequests, beforeDrag + 1, 'Releasing the pointer commits exactly once');
  assert.equal(await slider.isDisabled(), true);
  assert.equal(await panel.isVisible(), true, 'Saving must preserve the popover');
  holdSave = false;
  finishSave!();
  await page.waitForFunction(() => !document.querySelector<HTMLInputElement>('.reasoning-track input')?.disabled);
  assert.equal(state.settings.provider.reasoning, 'low');
  await slider.focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="Change reasoning level"]')?.textContent?.includes('high'),
  );
  assert.equal(state.settings.provider.reasoning, 'high');
  assert.equal(await panel.isVisible(), true);
  await screenshot('reasoning-control-dark');
  failSave = true;
  await slider.focus();
  await page.keyboard.press('Home');
  await page.waitForFunction(() => {
    const input = document.querySelector<HTMLInputElement>('.reasoning-track input');
    return input && !input.disabled && input.getAttribute('aria-valuetext') === 'high';
  });
  assert.equal(state.settings.provider.reasoning, 'high', 'A failed save must restore the actual saved level');
  assert.equal(await panel.isVisible(), true);
  failSave = false;
  const beforeKeyHold = saveRequests;
  await slider.focus();
  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(300);
  assert.equal(saveRequests, beforeKeyHold, 'A held key must not save before the interaction finishes');
  await page.keyboard.up('ArrowLeft');
  await page.waitForFunction(() => document.querySelector('[aria-label="Change reasoning level"]')?.textContent?.includes('low'));
  assert.equal(state.settings.provider.reasoning, 'low');
  state.settings.provider.reasoningLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  service.broadcast('host-changed', {});
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('.reasoning-track input')?.max === '6');
  await slider.focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.querySelector('[aria-label="Change reasoning level"]')?.textContent?.includes('max'));
  assert.equal(state.settings.provider.reasoning, 'max');
  state.settings.provider.reasoningLevels = ['high'];
  state.settings.provider.reasoning = 'high';
  service.broadcast('host-changed', {});
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('.reasoning-track input')?.max === '0');
  assert.equal(await slider.isDisabled(), true, 'A single supported level must remain a valid disabled slider');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'New conversation', exact: true }).first().click();
  const create = page.getByRole('dialog', { name: 'New conversation', exact: true });
  await create.waitFor();
  await screenshot('new-conversation-motion');
  await create.getByRole('button', { name: 'Create conversation', exact: true }).click();
  await create.waitFor({ state: 'hidden' });
  assert.equal(
    state.sessions.filter((s: any) => !s.isDraft).length,
    1,
    'Opening a draft must not create a real conversation',
  );
  assert.equal(await page.locator('.project-conversation').count(), 1);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('First draft message');
  await composer.press('Enter');
  await page.getByRole('button', { name: 'First draft message', exact: true }).waitFor();
  assert.equal(state.sessions.filter((s: any) => !s.isDraft).length, 2);
  await page.getByRole('button', { name: 'Delete First draft message', exact: true }).click();
  let removal = page.getByRole('dialog', { name: 'Delete conversation', exact: true });
  await removal.getByRole('button', { name: 'Cancel', exact: true }).click();
  await removal.waitFor({ state: 'hidden' });
  assert.equal(state.sessions.length, 2, 'Cancel must preserve conversation');
  await page.getByRole('button', { name: 'Delete First draft message', exact: true }).click();
  await removal.getByRole('button', { name: 'Delete conversation', exact: true }).click();
  await removal.waitFor({ state: 'hidden' });
  assert.equal(state.sessions.length, 1);
  await page
    .getByRole('button', { name: 'New conversation in Example project', exact: true })
    .click();
  assert.equal(state.sessions.filter((s: any) => !s.isDraft).length, 1);
  await page.getByRole('button', { name: 'Remove workspace Example project', exact: true }).click();
  removal = page.getByRole('dialog', { name: 'Remove workspace', exact: true });
  await removal.getByRole('button', { name: 'Remove workspace', exact: true }).click();
  await removal.waitFor({ state: 'hidden' });
  assert.equal(state.workspaces.length, 0);
  assert(state.sessions.every((s: any) => !s.workspace));
  await page.getByRole('button', { name: 'Open side chat', exact: true }).click();
  await page.getByRole('complementary', { name: 'Side panel', exact: true }).waitFor();
  await page.waitForFunction(() => {
    const r = document.querySelector('.workbench-side-panel')?.getBoundingClientRect();
    return r && r.left >= 0 && r.right <= innerWidth + 1;
  });
  assert.equal(
    await page.getByRole('textbox', { name: 'Message', exact: true }).count(),
    1,
    'There must be one composer for the active conversation',
  );
  await screenshot('side-chat-dark');
  assert(await page.locator('.workbench-side-panel .chat-input-controls').evaluate(element => {
    const bounds=element.getBoundingClientRect();
    return [...element.querySelectorAll('button')].filter(button=>button.getBoundingClientRect().width>0).every(button=>{
      const box=button.getBoundingClientRect();return box.left>=bounds.left-1&&box.right<=bounds.right+1;
    });
  }), 'All side chat controls must remain inside the composer');
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click();
  await page.getByText('Open the desktop app to use the terminal.', { exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Browser', exact: true }).click();
  await page.getByRole('heading', { name: 'Your assistant’s browser', exact: true }).waitFor();
  await screenshot('browser-panel-dark');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.getByRole('tab', { name: 'Chat', exact: true }).click();
  assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).count(), 1);
  await screenshot('side-chat-mobile');
  await page.getByRole('button', { name: 'Expand conversation', exact: true }).last().click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await reasoning.click();
  assert.equal(
    await page
      .locator('.reasoning-spectrum > span')
      .last()
      .evaluate((el) => getComputedStyle(el).transitionDuration),
    '1e-05s',
  );
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  await page.getByRole('button', { name: 'Open settings categories', exact: true }).click();
  await page.getByRole('button', { name: 'Model service', exact: true }).click();
  await screenshot('model-management-mobile');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      passed: true,
      saves,
      providerKeyIsolation: true,
      modelProfiles: true,
      reasoningSlider: true,
      reducedMotion: true,
      responsive: true,
    }),
  );
} finally {
  await page.close();
  await browser.close();
  await service.close();
}
