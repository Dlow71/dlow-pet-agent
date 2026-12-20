import { openSettings, openConversationResource } from './helpers/navigation.ts';
/** Real built desktop UI. Host data below is a fixture; no real credential or model success is simulated. */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';
import { resolveModelRules } from '../packages/contracts/src/model-rules.ts';
import {
  getModelProviders,
  modelConfiguration,
  selectProviderModel,
} from '../apps/desktop/src/model-providers.ts';

const now = Date.now();
const resources = resolve('apps/desktop/resources');
const state: any = {
  settings: {
    provider: {
      baseUrl: 'https://example.test/v1',
      model: 'fixture-model',
      hasApiKey: true,
      reasoning: 'high',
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
  if (method === 'resolve_model_config') { const { optionMaps: _, ...result } = resolveModelRules(args); return result; }
  if (method === 'get_snapshot') return state;
  if (method === 'get_transcript') return [];
  if (method === 'browser_preview') return null;
  if (method === 'open_chat_link') {
    assert.equal(args.href, 'https://example.test');
    assert.equal(args.replace, false);
    return { kind: 'browser' };
  }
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
const verifyReasoningGeometry = async () => {
  await page.waitForTimeout(150);
  const geometry = await page.locator('.reasoning-track').evaluate(track => {
    const input = track.querySelector<HTMLInputElement>('input')!;
    const range = input.getBoundingClientRect();
    const spectrum = track.querySelector<HTMLElement>('.reasoning-spectrum')!.getBoundingClientRect();
    const fill = track.querySelector<HTMLElement>('.reasoning-fill')!.getBoundingClientRect();
    const thumb = parseFloat(getComputedStyle(input).getPropertyValue('--reason-thumb-size'));
    const nodes = [...track.querySelectorAll('.reasoning-ticks span')].map(node => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    return {
      fillRight: fill.right,
      thumbCenter: range.x + thumb / 2 + (range.width - thumb) * (Number(input.max) ? Number(input.value) / Number(input.max) : 0),
      start: range.x + thumb / 2,
      travel: range.width - thumb,
      centerY: spectrum.y + spectrum.height / 2,
      nodes,
    };
  });
  assert(Math.abs(geometry.fillRight - geometry.thumbCenter) < 0.75,
    'The colored fill must stop at the thumb center, including between levels');
  geometry.nodes.forEach((node, index) => {
    const expected = geometry.start + (geometry.nodes.length > 1 ? geometry.travel * index / (geometry.nodes.length - 1) : 0);
    assert(Math.abs(node.x - expected) < 0.75, 'Every node must align with its actual native slider position');
    assert(Math.abs(node.y - geometry.centerY) < 0.75, 'Nodes must sit inside the track');
  });
};
const verifyUnfilledTail = async () => {
  const spectrum = page.locator('.reasoning-spectrum');
  const png = await spectrum.screenshot();
  const pixel = await page.evaluate(async base64 => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const color = [...context.getImageData(Math.floor(image.width * 0.91), Math.floor(image.height / 2), 1, 1).data];
    const expected = getComputedStyle(document.querySelector('.reasoning-spectrum')!).backgroundColor.match(/[\d.]+/g)!.slice(0, 3).map(Number);
    return { color, expected };
  }, png.toString('base64'));
  pixel.expected.forEach((channel, index) => assert(Math.abs(pixel.color[index] - channel) <= 2,
    'The actual pixels after the thumb must remain the neutral track color'));
};
try {
  await page.addInitScript(() => localStorage.setItem('dlow-sidebar-grouping', 'workspaces'));
  await page.goto(await service.open(), { waitUntil: 'networkidle' });
  await openSettings(page);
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
  await dialog.getByRole('checkbox', { name: 'Smart configuration', exact: true }).uncheck();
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
  assert.deepEqual(state.settings.provider.reasoningLevels, ['low', 'high']);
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
  await page.getByRole('button', { name: 'Composer options', exact: true }).click();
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
  const thumbSize = await slider.evaluate(element =>
    parseFloat(getComputedStyle(element).getPropertyValue('--reason-thumb-size')),
  );
  const beforeDrag = saveRequests;
  holdSave = true;
  const reasoningSaveStarted = new Promise<void>(resolve => { saveStarted = resolve; });
  await page.mouse.move(range.x + thumbSize / 2, range.y + range.height / 2);
  await page.mouse.down();
  await page.mouse.move(range.x + thumbSize / 2 + (range.width - thumbSize) * 0.36, range.y + range.height / 2, { steps: 16 });
  const dragValue = Number(await slider.inputValue());
  assert(Math.abs(dragValue - 0.36) < 0.02, 'The thumb follows the pointer between supported levels');
  assert.equal(await slider.getAttribute('aria-valuenow'), '0', 'Accessible preview stays on a supported level');
  await page.waitForTimeout(150);
  await verifyReasoningGeometry();
  await verifyUnfilledTail();
  await page.waitForTimeout(350);
  assert.equal(saveRequests, beforeDrag, 'A pause during dragging must not save or interrupt the gesture');
  assert.equal(await panel.isVisible(), true);
  assert.equal(await slider.isEnabled(), true);
  await page.mouse.up();
  await reasoningSaveStarted;
  assert.equal(Number(await slider.inputValue()), 0, 'Release snaps to the nearest supported level');
  assert.equal(saveRequests, beforeDrag + 1, 'Releasing the pointer commits exactly once');
  assert.equal(await slider.getAttribute('aria-disabled'), 'true');
  assert(await slider.evaluate(el => el === document.activeElement), 'Saving must retain range focus');
  assert.equal(await panel.isVisible(), true, 'Saving must preserve the popover');
  holdSave = false;
  finishSave!();
  await page.waitForFunction(() => !document.querySelector<HTMLInputElement>('.reasoning-track input')?.disabled);
  assert.equal(state.settings.provider.reasoning, 'low');
  await verifyReasoningGeometry();
  // Pointer capture must finish a gesture even after it leaves the popover.
  const beforeOutside = saveRequests;
  const activeRange = (await slider.boundingBox())!;
  await page.mouse.move(activeRange.x + activeRange.width / 2, activeRange.y + activeRange.height / 2);
  await page.mouse.down();
  await page.mouse.move(activeRange.x + activeRange.width + 100, activeRange.y + activeRange.height / 2, { steps: 12 });
  await page.waitForTimeout(220);
  assert.equal(saveRequests, beforeOutside);
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('[aria-label="Change reasoning level"]')?.textContent?.includes('high'));
  assert.equal(saveRequests, beforeOutside + 1, 'Outside release still commits exactly once');
  const beforeCancel = saveRequests;
  await slider.focus();
  await page.mouse.move(activeRange.x + activeRange.width - thumbSize / 2, activeRange.y + activeRange.height / 2);
  await page.mouse.down();
  await page.mouse.move(activeRange.x + thumbSize / 2, activeRange.y + activeRange.height / 2, { steps: 8 });
  await slider.dispatchEvent('pointercancel');
  await page.mouse.up();
  assert.equal(saveRequests, beforeCancel, 'A cancelled gesture must not save');
  assert.equal(Number(await slider.inputValue()), Number(await slider.getAttribute('max')));
  await verifyReasoningGeometry();
  await slider.focus(); await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.querySelector('[aria-label="Change reasoning level"]')?.textContent?.includes('low'));
  await screenshot('reasoning-nodes-dark-middle');
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await verifyUnfilledTail();
  await screenshot('reasoning-nodes-light-middle');
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await slider.focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="Change reasoning level"]')?.textContent?.includes('high'),
  );
  assert.equal(state.settings.provider.reasoning, 'high');
  await verifyReasoningGeometry();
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
  state.settings.provider.reasoningLevels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  service.broadcast('host-changed', {});
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('.reasoning-track input')?.max === '5');
  await slider.focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.querySelector('[aria-label="Change reasoning level"]')?.textContent?.includes('max'));
  assert.equal(state.settings.provider.reasoning, 'max');
  await verifyReasoningGeometry();
  await slider.focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.querySelector('[aria-label="Change reasoning level"]')?.textContent?.includes('high'));
  await verifyReasoningGeometry();
  await verifyUnfilledTail();
  await screenshot('reasoning-nodes-six-levels');
  state.settings.provider.reasoningLevels = ['high'];
  state.settings.provider.reasoning = 'high';
  service.broadcast('host-changed', {});
  await slider.waitFor({ state: 'hidden' });
  assert.equal(await panel.getByText('high', { exact: true }).count(), 1, 'A single supported level shows its label without a slider');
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
  const grouping = page.getByRole('button', { name: 'Group conversations by workspace', exact: true });
  if (await grouping.getAttribute('aria-pressed') === 'false') await grouping.click();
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
  const launcher = page.locator('.topbar-right').getByRole('button', { name: 'Open side tools', exact: true });
  assert.equal(await launcher.count(), 1, 'One launcher replaces the three permanent tool buttons');
  assert.equal(await page.getByRole('button', { name: 'Open side chat', exact: true }).count(), 0);
  await launcher.click();
  const startTab = page.getByRole('region', { name: 'New tab', exact: true });
  await startTab.waitFor();
  assert.equal(await page.getByRole('menu').count(), 0, 'The launcher opens a full start tab');
  await screenshot('new-side-tab-dark');
  await page.getByRole('button', { name: 'Close New tab tab', exact: true }).click();
  assert.equal(await page.locator('.workbench-side-panel').count(), 0, 'Closing the last tab closes the panel');
  await page.keyboard.press('Control+Shift+B');
  await startTab.waitFor();
  await startTab.getByRole('button', { name: /Terminal Run/ }).click();
  await page.getByRole('tab', { name: 'Terminal', exact: true }).waitFor();
  assert.equal(await page.locator('.workbench-side-panel > header [role="tab"]').count(), 1,
    'Only tools actually opened by the user appear in the tab strip');
  await launcher.click();
  await startTab.waitFor();
  const startAddress = startTab.getByRole('textbox', { name: 'Website or document address', exact: true });
  await startAddress.fill('https://draft.example.test');
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click();
  assert.equal(await page.getByRole('tab', { name: 'New tab', exact: true }).count(), 1,
    'Switching tabs must not close the start tab');
  await page.getByRole('tab', { name: 'New tab', exact: true }).click();
  assert.equal(await startAddress.inputValue(), 'https://draft.example.test', 'Switching preserves the start tab draft');
  await startAddress.fill('https://example.test');
  await startAddress.press('Enter');
  await page.getByRole('complementary', { name: 'Side panel', exact: true }).waitFor();
  assert.equal(await page.locator('.workbench-side-panel > header [role="tab"]').count(), 2);
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click();
  assert.equal(await page.locator('.terminal-panel').isVisible(), true);
  await page.getByRole('tab', { name: 'Browser', exact: true }).click();
  await page.waitForFunction(() => {
    const r = document.querySelector('.workbench-side-panel')?.getBoundingClientRect();
    return r && r.left >= 0 && r.right <= innerWidth + 1;
  });
  assert.equal(
    await page.getByRole('textbox', { name: 'Message', exact: true }).count(),
    1,
    'There must be one composer for the active conversation',
  );
  assert.equal(await page.getByRole('tab', { name: 'Chat', exact: true }).count(), 0);
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click();
  await page.getByText('Open the desktop app to use the terminal.', { exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Browser', exact: true }).click();
  await page.getByRole('heading', { name: 'Open a page', exact: true }).waitFor();
  await page.getByRole('textbox', { name: 'Website or document address' }).waitFor();
  await page.getByRole('button', { name: 'Assistant browser', exact: true }).click();
  await page.getByRole('heading', { name: 'Your assistant’s browser', exact: true }).waitFor();
  await screenshot('browser-panel-dark');
  await launcher.click();
  await startAddress.fill('unfinished document path');
  const sideTabs = page.locator('.workbench-side-panel > header');
  assert.equal(await sideTabs.locator('.side-panel-tab').count(), 3);
  assert.equal(await sideTabs.locator('.side-panel-tab').evaluateAll(tabs => tabs.every(tab => {
    const group = tab.getBoundingClientRect();
    const close = tab.querySelector('.side-panel-tab-close')!.getBoundingClientRect();
    return close.left >= group.left && close.right <= group.right && close.top >= group.top && close.bottom <= group.bottom;
  })), true, 'Each close button must be inside its own tab');
  await sideTabs.getByRole('tab', { name: 'New tab', exact: true }).press('ArrowLeft');
  assert.equal(await sideTabs.getByRole('tab', { name: 'Browser', exact: true }).getAttribute('aria-selected'), 'true');
  await sideTabs.getByRole('button', { name: 'Close Terminal tab', exact: true }).click();
  assert.equal(await sideTabs.getByRole('tab', { name: 'Browser', exact: true }).getAttribute('aria-selected'), 'true',
    'Closing an inactive tab preserves the active tab');
  assert.equal(await page.locator('.terminal-panel').count(), 0);
  await sideTabs.getByRole('button', { name: 'Close Browser tab', exact: true }).click();
  assert.equal(await sideTabs.getByRole('tab', { name: 'New tab', exact: true }).getAttribute('aria-selected'), 'true',
    'Closing the active tab selects its neighbor');
  assert.equal(await startAddress.inputValue(), 'unfinished document path');
  await sideTabs.getByRole('tab', { name: 'New tab', exact: true }).press('Delete');
  assert.equal(await page.locator('.workbench-side-panel').count(), 0);
  await page.waitForFunction(() => document.activeElement === document.querySelector('.side-panel-launcher'));
  // Reopen the browser for the existing responsive layout assertions.
  await launcher.click();
  await startAddress.fill('https://example.test');
  await startAddress.press('Enter');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).count(), 1);
  await screenshot('browser-panel-mobile');
  await page.getByRole('button', { name: 'Close Browser tab', exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  state.settings.provider.reasoningLevels = ['low', 'high'];
  service.broadcast('host-changed', {});
  await reasoning.click();
  await page.getByRole('slider', { name: 'Reasoning effort', exact: true }).waitFor();
  assert.equal(
    await page
      .locator('.reasoning-fill')
      .last()
      .evaluate((el) => getComputedStyle(el).transitionDuration),
    '1e-05s',
  );
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await openSettings(page);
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
