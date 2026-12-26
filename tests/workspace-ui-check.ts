import { openSettings, openConversationResource } from './helpers/navigation.ts';
/** Real built UI + compiled runtime, with a clearly isolated native-dialog/account fixture. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';
import { RuntimeClient } from './helpers/runtime-client.ts';
import { getModelProviders, modelConfiguration } from '../apps/desktop/src/model-providers.ts';
import { resolveModelRules } from '../packages/contracts/src/model-rules.ts';

const resources = resolve('apps/desktop/resources');
const directory = await mkdtemp(join(tmpdir(), 'dlow-workspace-ui-'));
const project = join(directory, 'project');
const secondProject = join(directory, 'second-project');
await mkdir(secondProject);
const projectId = randomUUID();
const secondId = randomUUID();
await mkdir(project);
await mkdir(join(directory, 'sessions'));
await writeFile(join(project, 'demo.ts'), 'export const value = 1;\n');
await writeFile(join(project, 'slow.ts'), 'export const slow = true;\n');
execFileSync('git', ['init', '-q', project]);
execFileSync('git', ['-C', project, 'add', '.']);
execFileSync('git', [
  '-C',
  project,
  '-c',
  'user.name=Fixture',
  '-c',
  'user.email=fixture@example.test',
  'commit',
  '-qm',
  'baseline',
]);
const runtime = new RuntimeClient(join(directory, 'sessions'));
const id = randomUUID();
const now = Date.now();
const state: any = {
  settings: {
    provider: {
      baseUrl: 'https://example.test/v1',
      model: 'fixture-model',
      hasApiKey: true,
      api: 'openai-completions',
      maxTokens: 8192,
      contextWindow: 131072,
      vision: true,
    },
    language: 'en',
    petSize: 160,
    reducedMotion: true,
    activeSkin: 'dlow.white-bear',
    capabilities: { office: true, browser: true },
  },
  sessions: [{ id, title: '', messages: [], createdAt: now, updatedAt: now, workspace: null }],
  workspaces: [{ id: secondId, root: secondProject, name: 'second-project', commands: false }],
  activeSessionId: id,
  reminders: [],
  runtime: { state: 'ready' },
  run: null,
  assets: [],
  approvals: [],
  account: {
    status: 'signed_out',
    baseUrl: 'https://example.test',
    display: { kind: 'QUOTA', symbol: '', rate: 1 },
    subscriptions: [],
  },
};
let providerSaves = 0;
let computerChecks = 0;
const submissions: any[] = [];
let rejectSubmission = false;
let cancellations = 0;
let expectedFailures = 0;
const archivedSessions = new Map<string, any>();
state.archivedSessions = [];
const uploaded = join(directory, 'attachments');
await mkdir(uploaded);
let holdRead = false;
let notifyRead!: () => void;
let releaseRead!: () => void;
const readStarted = new Promise<void>((resolve) => {
  notifyRead = resolve;
});
const heldRead = new Promise<void>((resolve) => {
  releaseRead = resolve;
});
const skillEditor = join(directory, 'skill-editor');
await mkdir(skillEditor);
await writeFile(
  join(skillEditor, 'SKILL.md'),
  '---\nname: fixture-workflow\ndescription: A local workflow for UI verification.\n---\nOriginal workflow instructions.\n',
);
const skillRoots = new Map<string, { editor?: string; snapshot: string }>();
state.skills = [];
for (const name of ['document-workflow', 'web-compare', 'project-review']) {
  const root = resolve('assets/skills', name);
  const metadata = await runtime.request('skill_inspect', { root });
  const id = `bundled.${name}`;
  state.skills.push({ ...metadata, id, source: 'bundled', mode: 'auto' });
  skillRoots.set(id, { snapshot: root });
}
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method, args) => {
  if (method === 'get_snapshot') return state;
  if (method === 'editor_text' || method === 'list_commands') return runtime.request(method, args);
  if (method === 'mcp_config') return [];
  if (method === 'mcp_status') return { servers: [], diagnostics: '' };
  if (method === 'account_setup_agent') {
    // Rendering fixture only; the real account/credential flow has separate host and live checks.
    state.account = { ...state.account, status: 'signed_in', user: { id: 8, username: 'fixture' },
      wallet: { remainingQuota: 500000, usedQuota: 0, requestCount: 0 },
      agentConnection: { status: 'ready', suppliers: 1, groups: 2, models: 4, model: 'gpt-6.1-sol', supplier: 'Fixture provider', groupName: 'Primary' } };
    return state.account;
  }
  if (method === 'refresh_skills') return { skills: state.skills, diagnostics: [] };
  // UI fixture only. Real installation and GUI execution are verified separately.
  if (method === 'inspect_computer_use') return { supported: true, available: ++computerChecks > 1, error: computerChecks === 1 ? 'Open the official Codex/ChatGPT app and set up its unified Computer Use runtime.' : null };
  if (method === 'get_transcript') return [];
  if (method === 'lease') return {};
  if (method === 'choose_skill') {
    const snapshot = join(directory, `skill-version-${randomUUID()}`);
    await cp(skillEditor, snapshot, { recursive: true });
    const metadata = await runtime.request('skill_inspect', { root: snapshot });
    const record = { ...metadata, id: 'local.fixture-workflow', source: 'local', mode: 'manual' };
    state.skills.push(record);
    skillRoots.set(record.id, { editor: skillEditor, snapshot });
    return record;
  }
  if (method === 'skill_action') {
    const record = state.skills.find((skill: any) => skill.id === args.id);
    assert.ok(record);
    const roots = skillRoots.get(record.id)!;
    if (args.action === 'content')
      return { text: await readFile(join(roots.snapshot, 'SKILL.md'), 'utf8') };
    if (args.action === 'mode') record.mode = args.mode;
    if (args.action === 'remove' || args.action === 'restore')
      record.archived = args.action === 'remove';
    if (args.action === 'refresh') {
      const snapshot = join(directory, `skill-version-${randomUUID()}`);
      await cp(roots.editor!, snapshot, { recursive: true });
      Object.assign(record, await runtime.request('skill_inspect', { root: snapshot }));
      roots.snapshot = snapshot;
    }
    return record;
  }
  if (method === 'choose_workspace') {
    let workspace = state.workspaces.find((item: any) => item.id === projectId);
    if (!workspace) {
      workspace = {
        ...(await runtime.request('workspace_inspect', { root: project })),
        id: projectId,
      };
      state.workspaces.unshift(workspace);
    }
    if (args.sessionId)
      state.sessions.find((item: any) => item.id === args.sessionId).workspace = workspace;
    return workspace;
  }
  if (method === 'create_session') {
    const session = {
      id: randomUUID(),
      title: '',
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      workspace: state.workspaces.find((item: any) => item.id === args.workspaceId) ?? null,
    };
    state.sessions.unshift(session);
    state.activeSessionId = session.id;
    return session.id;
  }
  if (method === 'select_session') {
    state.activeSessionId = args.id;
    return;
  }
  if (method === 'set_session_archived') {
    if (args.archived) {
      assert.ok(
        !(state.run?.sessionId === args.id && ['running', 'starting'].includes(state.run?.status)),
      );
      const index = state.sessions.findIndex((session: any) => session.id === args.id);
      assert.ok(index >= 0);
      const [session] = state.sessions.splice(index, 1);
      archivedSessions.set(session.id, session);
      state.archivedSessions.unshift({
        id: session.id,
        title: session.title,
        archivedAt: Date.now(),
        workspaceName: session.workspace?.name,
      });
      if (state.activeSessionId === session.id) state.activeSessionId = state.sessions[0].id;
    } else {
      const session = archivedSessions.get(String(args.id));
      assert.ok(session);
      state.sessions.unshift(session);
      state.archivedSessions = state.archivedSessions.filter((item: any) => item.id !== args.id);
      archivedSessions.delete(session.id);
      state.activeSessionId = session.id;
    }
    return;
  }
  if (method === 'select_workspace') {
    state.sessions.find((item: any) => item.id === args.sessionId).workspace =
      state.workspaces.find((item: any) => item.id === args.workspaceId) ?? null;
    return;
  }
  if (method === 'configure_workspace') {
    state.sessions.find((item: any) => item.id === args.sessionId).workspace.commands =
      args.commands;
    return;
  }
  if (method === 'workspace_action') {
    const workspace = state.sessions.find((item: any) => item.id === args.sessionId)?.workspace;
    assert.ok(workspace, 'Workspace actions require the conversation’s selected project');
    const result = await runtime.request(String(args.action), {
      ...(args.args as object),
      root: workspace.root,
    });
    if (holdRead && args.action === 'workspace_read' && (args.args as any).path === 'slow.ts') {
      notifyRead();
      await heldRead;
    }
    return result;
  }
  if (method === 'test_connection')
    return { selectedModelListed: true, models: ['fixture-model', 'gpt-6-astra'] };
  if (method === 'resolve_model_config') {
    const { optionMaps: _, ...resolution } = resolveModelRules(args as Parameters<typeof resolveModelRules>[0]);
    return resolution;
  }
  if (method === 'save_settings') {
    providerSaves++;
    state.settings = args.settings;
    state.settings.provider.baseUrl = state.settings.provider.baseUrl.trim().replace(/\/+$/, '');
    state.settings.modelProviders = getModelProviders(state.settings);
    const profile = state.settings.modelProviders.find((p: any) => p.id === (state.settings.provider.providerId ?? 'legacy'));
    if (profile) {
      profile.baseUrl = state.settings.provider.baseUrl;
      const index = profile.models.findIndex((m: any) => m.id === state.settings.provider.model);
      if (index < 0) profile.models.push(modelConfiguration(state.settings.provider));
      else profile.models[index] = { ...profile.models[index], ...modelConfiguration(state.settings.provider) };
    }
    return;
  }
  if (method === 'upload_asset') {
    assert.ok(state.sessions.some((item: any) => item.id === args.sessionId));
    const bytes = Buffer.from(String(args.dataBase64), 'base64');
    const asset = {
      id: randomUUID(),
      sessionId: args.sessionId,
      name: args.name,
      kind: 'attachment',
      extension: String(args.name).split('.').at(-1),
      size: bytes.length,
      createdAt: Date.now(),
    };
    await writeFile(join(uploaded, asset.id), bytes);
    state.assets.push(asset);
    return asset;
  }
  if (method === 'preview_asset') {
    const asset = state.assets.find((item: any) => item.id === args.id);
    assert.ok(asset && asset.extension === 'png');
    return {
      type: 'image',
      src: `data:image/png;base64,${(await readFile(join(uploaded, asset.id))).toString('base64')}`,
      blocks: [],
      nextCursor: null,
    };
  }
  if (method === 'send_message') {
    submissions.push(args);
    if (args.message === 'Retry terminal receipt' && submissions.filter(s => s.message === args.message).length === 1)
      return { id: args.requestId, status: 'failed', error: 'Runtime startup failed' };
    if (rejectSubmission) {
      rejectSubmission = false;
      throw new Error('Fixture submission rejected');
    }
    const session = state.sessions.find((item: any) => item.id === args.sessionId);
    if (args.message !== '/compact')
      session.messages.push({
        id: randomUUID(),
        role: 'user',
        text: args.message,
        status: 'committed',
        createdAt: Date.now(),
      });
    state.run = {
      id: randomUUID(),
      sessionId: args.sessionId,
      status: 'running',
      startedAt: Date.now(),
    };
    return state.run;
  }
  if (method === 'cancel_run') {
    cancellations++;
    state.run.status = 'cancelled';
    return;
  }
  throw new Error(`Unexpected UI method ${method}`);
});
const url = await service.open();
const metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', metadata.executable),
  headless: true,
});
const errors: string[] = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1380, height: 950 },
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const leaveSettings = async () => {
    if (await page.locator('.settings-workspace').isVisible())
      await page.getByRole('button', { name: 'Back to workbench', exact: true }).click();
  };
  const conversations = async () => {
    await leaveSettings();
    if (!(await page.getByRole('button', { name: 'Conversations', exact: true }).isVisible()))
      await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
    await page.getByRole('button', { name: 'Conversations', exact: true }).click();
  };
  const settingsCategory = async (name: string) => {
    if (!(await page.locator('.settings-workspace').isVisible()))
      await openSettings(page);
    if (!(await page.locator('.settings-navigation').isVisible()))
      await page.getByRole('button', { name: 'Open settings categories', exact: true }).click();
    await page
      .getByRole('navigation', { name: 'Settings categories', exact: true })
      .getByRole('button', { name, exact: true })
      .click();
  };
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (
      response.status() === 400 &&
      new URL(response.url()).pathname.endsWith('/api/invoke') &&
      response.request().postDataJSON()?.method === 'send_message' &&
      expectedFailures > 0
    ) {
      expectedFailures--;
      return;
    }
    if (response.status() >= 400)
      errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
  });
  page.on('dialog', (dialog) => {
    void dialog.accept();
  });
  await page.goto(url.replace('index.html', 'index.html'), { waitUntil: 'networkidle' });
  await page.getByRole('button',{name:'Group conversations by workspace'}).click();
  assert.equal(await page.locator('.rail-brand strong, .rail-brand img').count(), 0, 'Navigation has no dedicated brand heading');
  assert.equal(await page.locator('.chat-welcome img').count(), 0);
  assert.equal(
    await page.getByRole('textbox', { name: 'Message', exact: true }).getAttribute('placeholder'),
    'Message Waven…',
  );
  assert.equal(await page.locator('canvas').count(), 0);
  await page.getByRole('button', { name: 'More tools', exact: true }).click();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await page
    .getByRole('heading', { name: 'One workspace for your next step.', exact: true })
    .waitFor();
  assert.equal(await page.locator('canvas').count(), 0);
  assert.equal(await page.locator('.overview-brand').getAttribute('src'), '/brand.png');
  await mkdir(resolve('.local/screenshots'), { recursive: true });
  await page.screenshot({
    path: resolve('.local/screenshots/dlowapi-overview.png'),
    fullPage: true,
  });
  await openConversationResource(page, 'Project files');
  await page.getByRole('button', { name: 'Open project folder', exact: true }).click();
  await page.getByRole('button', { name: 'demo.ts', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Source editor' });
  assert.equal(await editor.inputValue(), 'export const value = 1;\n');
  await editor.fill('export const value = 2;\n');
  await page.getByRole('button', { name: 'Save file', exact: true }).click();
  await page.waitForFunction(() => {
    const button = document.querySelector('.workspace-editor-heading .primary');
    return button?.textContent?.includes('Save file') && button.hasAttribute('disabled');
  });
  assert.equal(await readFile(join(project, 'demo.ts'), 'utf8'), 'export const value = 2;\n');
  // A delayed response for an earlier file must not replace the user's newer selection.
  holdRead = true;
  await page.getByRole('button', { name: 'slow.ts', exact: true }).click();
  await readStarted;
  const latestRead = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/invoke') &&
      response.request().postDataJSON()?.args?.args?.path === 'demo.ts',
  );
  await page.getByRole('button', { name: 'demo.ts', exact: true }).click();
  await latestRead;
  const earlierRead = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/invoke') &&
      response.request().postDataJSON()?.args?.args?.path === 'slow.ts',
  );
  releaseRead();
  await (await earlierRead).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  assert.equal(await editor.inputValue(), 'export const value = 2;\n');
  assert.match(await page.locator('.workspace-editor-heading').innerText(), /demo\.ts/);
  await page.getByRole('button', { name: /^Changes/ }).click();
  await page.getByRole('button', { name: /M.*demo\.ts/ }).click();
  await page.getByText('+export const value = 2;', { exact: true }).waitFor();
  await page.getByRole('checkbox', { name: /Allow local commands/ }).check();
  assert.equal(state.sessions.find((item: any) => item.id === id).workspace.commands, true);
  await mkdir(resolve('.local/screenshots'), { recursive: true });
  await page.screenshot({
    path: resolve('.local/screenshots/workspace-desktop.png'),
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Code with Pi', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('@demo');
  await page.getByText('demo.ts', { exact: true }).filter({ visible: true }).first().waitFor();
  await composer.fill('');
  await page.getByRole('button', { name: 'Composer options', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh models', exact: true }).click();
  await page.locator('.model-selector>button').click();
  await page.getByText('gpt-6-astra', { exact: true }).click();
  await page.waitForFunction(() =>
    document.querySelector('.model-selector>button')?.textContent?.includes('gpt-6-astra'),
  );
  assert.equal(state.settings.provider.model, 'gpt-6-astra');
  assert.equal(providerSaves, 1);
  await page.getByRole('button', { name: 'Change reasoning level', exact: true }).click();
  await page.getByRole('slider', { name: 'Reasoning effort', exact: true }).focus();
  await page.keyboard.press('Home');
  const highIndex = state.settings.provider.reasoningLevels.indexOf('high');
  assert(highIndex >= 0);
  for (let i = 0; i < highIndex; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="Change reasoning level"]')?.textContent?.includes('high'),
  );
  assert.equal(state.settings.provider.reasoning, 'high');
  await page.locator('.desktop-composer input[type="file"]').setInputFiles({
    name: 'fixture-notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('native attachment fixture'),
  });
  await page.locator('.selected-files').getByText('fixture-notes.txt', { exact: true }).waitFor();
  const attachment = state.assets.find((asset: any) => asset.name === 'fixture-notes.txt');
  assert.equal(await readFile(join(uploaded, attachment.id), 'utf8'), 'native attachment fixture');
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  await composer.evaluate((element, data) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File([Uint8Array.from(atob(data), (character) => character.charCodeAt(0))], 'clipboard', {
        type: 'image/png',
      }),
    );
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    );
  }, png);
  await page.locator('.selected-image-thumbnail').waitFor();
  const image = state.assets.find((asset: any) => asset.extension === 'png');
  assert.ok(image.name.endsWith('.png'));
  assert.equal((await readFile(join(uploaded, image.id))).toString('base64'), png);
  await page
    .locator('.selected-files')
    .getByRole('button', { name: image.name, exact: true })
    .click();
  const imageDialog = page.getByRole('dialog', { name: image.name, exact: true });
  await imageDialog.locator('img.image-file-preview').waitFor();
  await imageDialog
    .locator('img.image-file-preview')
    .evaluate((image: HTMLImageElement) => image.decode());
  assert.equal(
    await imageDialog.locator('img').getAttribute('src'),
    `data:image/png;base64,${png}`,
  );
  await imageDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.screenshot({
    path: resolve('.local/screenshots/ui-upgrade-image-paste.png'),
    fullPage: true,
  });
  await composer.fill('Native composer fixture');
  await composer.press('Enter');
  await page.getByTitle('Stop agent', { exact: true }).waitFor();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLButtonElement>('.conversation-row.selected .conversation-archive')
        ?.disabled,
  );
  assert.equal(submissions.at(-1).sessionId, id);
  assert.deepEqual(submissions.at(-1).attachmentIds, [attachment.id, image.id]);
  await page.getByTitle('Stop agent', { exact: true }).click();
  await page.getByTitle('Stop agent', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(cancellations, 1);
  await composer.evaluate((element, data) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File([Uint8Array.from(atob(data), (character) => character.charCodeAt(0))], 'image.png', {
        type: 'image/png',
      }),
    );
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    );
  }, png);
  await page.locator('.selected-image-thumbnail').waitFor();
  await composer.press('Enter');
  await page.getByTitle('Stop agent', { exact: true }).waitFor();
  assert.equal(submissions.at(-1).message, 'Please review these attachments.');
  assert.equal(submissions.at(-1).attachmentIds.length, 1);
  await page.getByTitle('Stop agent', { exact: true }).click();
  await page.getByTitle('Stop agent', { exact: true }).waitFor({ state: 'hidden' });
  await composer.press('ArrowUp');
  await composer.press('Enter');
  assert.equal(await composer.inputValue(), 'Native composer fixture');
  await composer.fill('Retry this fixture');
  rejectSubmission = true;
  expectedFailures = 1;
  await composer.press('Enter');
  await page
    .getByRole('alert')
    .getByText('Error: Fixture submission rejected', { exact: true })
    .waitFor();
  assert.equal(submissions.at(-1).message, 'Retry this fixture');
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLTextAreaElement>('.chat-input-textarea')?.value ===
      'Retry this fixture',
  ).catch(async error => {
    throw new Error(`Rejected fixture draft was ${JSON.stringify(await composer.inputValue())}: ${error.message}`);
  });
  const failedRequest = submissions.at(-1).requestId;
  await composer.press('Enter');
  await page.getByTitle('Stop agent', { exact: true }).waitFor();
  assert.equal(submissions.at(-1).requestId, failedRequest);
  await page.getByTitle('Stop agent', { exact: true }).click();
  await page.getByTitle('Stop agent', { exact: true }).waitFor({ state: 'hidden' });
  await composer.fill('/compact');
  await composer.press('Enter');
  // A previous run's stop control can still be visible during snapshot delivery.
  // Await this request's actual server receipt before inspecting its payload.
  const compactDeadline = Date.now() + 5000;
  while (submissions.at(-1)?.message !== '/compact' && Date.now() < compactDeadline)
    await new Promise(resolve => setTimeout(resolve, 10));
  await page.getByTitle('Stop agent', { exact: true }).waitFor();
  assert.equal(submissions.at(-1).message, '/compact');
  await page.getByTitle('Stop agent', { exact: true }).click();
  await page.getByTitle('Stop agent', { exact: true }).waitFor({ state: 'hidden' });
  await composer.fill('Retry terminal receipt');
  await composer.press('Enter');
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.chat-input-textarea')?.value === 'Retry terminal receipt');
  const terminalRequest = submissions.at(-1).requestId;
  await composer.press('Enter');
  await page.getByTitle('Stop agent', { exact: true }).waitFor();
  assert.notEqual(submissions.at(-1).requestId, terminalRequest);
  await page.getByTitle('Stop agent', { exact: true }).click();
  await page.getByTitle('Stop agent', { exact: true }).waitFor({ state: 'hidden' });
  await composer.fill('Draft preserved while configuring the app');
  await openSettings(page);
  await page.getByRole('heading', { name: 'General', exact: true }).waitFor();
  assert.equal(await page.locator('.app-shell').isVisible(), false);
  assert.equal(await page.locator('.settings-navigation').isVisible(), true);
  assert.equal(await page.getByRole('button', { name: 'Conversations', exact: true }).count(), 0);
  const categoryMenu = page.getByRole('navigation', { name: 'Settings categories', exact: true });
  assert.equal(await categoryMenu.getByRole('button').count(), 7);
  assert.equal(await categoryMenu.getByRole('button', { name: 'MCP services', exact: true }).count(), 1);
  await settingsCategory('Built-in tools');
  const switchSize = await page
    .getByRole('checkbox', { name: 'Office files', exact: true })
    .boundingBox();
  assert.equal(switchSize?.height, 22);
  await page.screenshot({ path: resolve('.local/screenshots/compact-switches.png') });
  await settingsCategory('General');
  assert.equal(
    await categoryMenu
      .getByRole('button', { name: 'General', exact: true })
      .getAttribute('aria-current'),
    'page',
  );
  await page.screenshot({ path: resolve('.local/screenshots/settings-categories-general.png') });
  const settingsSearch = page.getByRole('searchbox', { name: 'Search settings', exact: true });
  await settingsSearch.fill('reasoning');
  assert.equal(await categoryMenu.getByRole('button').count(), 1);
  await settingsSearch.fill('unmatched-setting-fixture');
  await page.getByText('No matching settings', { exact: true }).waitFor();
  await settingsSearch.fill('');
  await settingsCategory('Skills');
  assert.equal(await page.locator('.skill-card').count(), 3);
  const skillLayout = await page.locator('.skill-card-heading').first().evaluate((heading) => {
    const title = heading.querySelector('.skill-card-title')!;
    const mode = heading.querySelector('select')!;
    return {
      titleWidth: title.getBoundingClientRect().width,
      modeWidth: mode.getBoundingClientRect().width,
      flexShrink: getComputedStyle(mode).flexShrink,
      width: getComputedStyle(mode).width,
    };
  });
  assert.ok(skillLayout.titleWidth > 200 && skillLayout.modeWidth < 220, JSON.stringify(skillLayout));
  const submissionsBeforeSkillSelection = submissions.length;
  await page.getByRole('button', { name: 'Import folder', exact: true }).click();
  const skillCard = page
    .locator('.skill-card')
    .filter({ has: page.getByRole('heading', { name: 'fixture-workflow', exact: true }) });
  await skillCard.waitFor();
  const firstHash = state.skills.find((skill: any) => skill.id === 'local.fixture-workflow').hash;
  await skillCard.getByRole('combobox').selectOption('auto');
  await page.getByText('Skill settings saved', { exact: true }).waitFor();
  assert.equal(
    state.skills.find((skill: any) => skill.id === 'local.fixture-workflow').mode,
    'auto',
  );
  await writeFile(
    join(skillEditor, 'SKILL.md'),
    '---\nname: fixture-workflow\ndescription: A local workflow for UI verification.\n---\nRefreshed workflow instructions.\n',
  );
  await skillCard.getByRole('button', { name: 'Refresh skill', exact: true }).click();
  await page.getByText('Skill refreshed. Changes apply to the next task.', { exact: true }).waitFor();
  assert.notEqual(
    state.skills.find((skill: any) => skill.id === 'local.fixture-workflow').hash,
    firstHash,
  );
  await skillCard.getByRole('button', { name: 'View instructions', exact: true }).click();
  const instructions = page.getByRole('dialog', { name: 'Skill instructions', exact: true });
  await instructions.getByText('Refreshed workflow instructions.', { exact: false }).waitFor();
  await page.keyboard.press('Escape');
  await instructions.waitFor({ state: 'hidden' });
  await skillCard.getByRole('button', { name: 'Remove', exact: true }).click();
  await skillCard.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Removed', exact: true }).click();
  await skillCard.getByRole('button', { name: 'Restore', exact: true }).click();
  await skillCard.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Installed', exact: true }).click();
  await skillCard.getByRole('combobox').selectOption('manual');
  await page.getByText('Skill settings saved', { exact: true }).waitFor();
  await page.screenshot({ path: resolve('.local/screenshots/skills-library.png') });
  await skillCard.getByRole('button', { name: 'Use skill', exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLTextAreaElement>('.chat-input-textarea')?.value ===
      '/skill:fixture-workflow ',
  );
  assert.equal(
    submissions.length,
    submissionsBeforeSkillSelection,
    'Selecting a skill prepares a draft without generating a reply',
  );
  await composer.fill('/skill:fixture');
  await page.getByRole('button', { name: /skill:fixture-workflow/ }).waitFor();
  await composer.press('Escape');
  await composer.fill('Draft preserved while configuring the app');
  await settingsCategory('Model service');
  const modelId = page.getByRole('textbox', { name: 'Model ID', exact: true });
  await modelId.fill('fixture-unsaved-model');
  await settingsCategory('Appearance');
  await page.getByRole('checkbox', { name: /^Reduce motion/ }).click();
  await page.waitForFunction(
    () =>
      !document.querySelector<HTMLInputElement>(
        'section[aria-labelledby="appearance-motion"] input',
      )!.checked,
  );
  await settingsCategory('Built-in tools');
  assert.equal(await page.getByRole('checkbox', { name: 'Codex Computer Use', exact: true }).isChecked(), false);
  await page.getByRole('button', { name: 'Check installation', exact: true }).click();
  await page.getByText('Codex Computer Use is not ready.', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Check installation', exact: true }).click();
  await page.getByText('Codex Computer Use installation detected.', { exact: false }).waitFor();
  state.settings.provider.vision = false;
  service.broadcast('host-changed', {});
  await page.getByRole('checkbox', { name: 'Codex Computer Use', exact: true }).check();
  const enableImages = page.getByRole('checkbox', { name: 'Enable image input for the current model', exact: true });
  await enableImages.check();
  await page.getByText('Computer Use grants a task broad access', { exact: false }).waitFor();
  await page.getByRole('checkbox', { name: 'Office files', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  assert.equal(state.settings.capabilities.office, false);
  assert.equal(state.settings.capabilities.computer, true);
  assert.equal(state.settings.provider.vision, true);
  assert.equal(
    state.settings.provider.model,
    'gpt-6-astra',
    'Saving tools must not submit unsaved model edits',
  );
  assert.equal(state.settings.reducedMotion, false);
  await settingsCategory('Model service');
  assert.equal(
    await modelId.inputValue(),
    'fixture-unsaved-model',
    'Category switches and host updates preserve drafts',
  );
  await modelId.fill('gpt-6-astra');
  await settingsCategory('Built-in tools');
  await page.getByRole('checkbox', { name: 'Office files', exact: true }).check();
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await settingsCategory('Appearance');
  await page.getByRole('checkbox', { name: /^Reduce motion/ }).click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLInputElement>(
        'section[aria-labelledby="appearance-motion"] input',
      )!.checked,
  );
  await settingsCategory('Account');
  await page.getByRole('heading', { name: 'Your account, at a glance.', exact: true }).waitFor();
  // Restored account rendering exposes one sync action and a direct path back to the draft.
  state.account.status = 'signed_in';
  service.broadcast('host-changed', {});
  await page.getByRole('button', { name: 'Connect models', exact: true }).click();
  await page.getByText('1 provider · 2 groups · 4 models', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Start chatting', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  assert.equal(await composer.inputValue(), 'Draft preserved while configuring the app');
  await page.keyboard.press('Control+,');
  await settingsCategory('Model service');
  await page.locator('.provider-storage summary').click();
  await page.getByRole('combobox', { name: /^API key storage/ }).click();
  await page.getByRole('option', { name: 'Local configuration file (no keychain prompts)', exact: true }).click();
  await page.getByText('Re-enter your API key to change storage. Existing keys are not copied automatically.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Fetch models', exact: true }).isDisabled(), true);
  await page.getByRole('textbox', { name: 'API key', exact: true }).fill('FIXTURE_DRAFT_STORAGE_KEY');
  assert.equal(await page.getByRole('button', { name: 'Fetch models', exact: true }).isEnabled(), true);
  await page.getByRole('textbox', { name: 'API key', exact: true }).fill('');
  assert.equal(await page.getByRole('button', { name: 'Fetch models', exact: true }).isDisabled(), true);
  await page.getByRole('combobox', { name: /^API key storage/ }).click();
  await page.getByRole('option', { name: 'System credential store', exact: true }).click();
  await page.getByLabel('Maximum output tokens', { exact: true }).fill('4096');
  await page.getByLabel('Context window (tokens)', { exact: true }).fill('131072');
  await page
    .getByRole('textbox', { name: 'Base URL', exact: true })
    .fill('https://example.test/v1/');
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLInputElement>('.settings-workspace input[type=url]')?.value ===
      'https://example.test/v1',
  );
  assert.equal(
    await page.getByRole('button', { name: 'Save settings', exact: true }).isDisabled(),
    true,
  );
  await conversations();
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  assert.equal(await composer.inputValue(), 'Draft preserved while configuring the app');
  await page.keyboard.press('Control+,');
  await page.getByRole('heading', { name: 'General', exact: true }).waitFor();
  await page.keyboard.press('Control+,');
  assert.equal(await composer.inputValue(), 'Draft preserved while configuring the app');
  const submissionsBeforeModelCommand = submissions.length;
  await composer.fill('/model');
  await composer.press('Enter');
  await page.getByRole('heading', { name: 'Model service', exact: true }).waitFor();
  assert.equal(submissions.length, submissionsBeforeModelCommand);
  await conversations();
  assert.equal(state.settings.provider.maxTokens, 4096);
  assert.equal(state.settings.provider.model, 'gpt-6-astra');
  // A project is a persistent group with multiple independent conversations.
  const group = page.locator(`[data-workspace-id="${projectId}"]`);
  assert.equal(await group.locator('.project-conversation').count(), 1);
  await composer.fill('Original conversation draft');
  await group.getByRole('button', { name: 'New conversation in project', exact: true }).click();
  assert.equal(state.sessions.length, 2);
  assert.equal(state.sessions[0].workspace.id, projectId);
  assert.equal(state.sessions[0].workspace.commands, true);
  await group.locator('.project-conversation').nth(1).waitFor();
  assert.equal(await composer.inputValue(), '');
  await page.screenshot({
    path: resolve('.local/screenshots/ui-upgrade-welcome.png'),
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Work through an idea', exact: true }).click();
  assert.equal(
    await composer.inputValue(),
    'Help me think through an idea, one question at a time.',
  );
  await composer.fill('Second conversation draft');
  await group.locator('.project-conversation').nth(1).click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLTextAreaElement>('.chat-input-textarea')?.value ===
      'Original conversation draft',
  );
  await group.locator('.project-conversation').nth(0).click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLTextAreaElement>('.chat-input-textarea')?.value ===
      'Second conversation draft',
  );
  assert.equal(await group.locator('.project-conversation').count(), 2);
  assert.equal(
    await page
      .getByRole('combobox', { name: 'Conversation workspace', exact: true })
      .getAttribute('data-value'),
    projectId,
  );
  await group.getByRole('button', { name: /project/, expanded: true }).click();
  assert.equal(await group.locator('.project-conversation').count(), 0);
  await group.getByRole('button', { name: /project/, expanded: false }).click();
  assert.equal(await group.locator('.project-conversation').count(), 2);
  await page.locator('.workspace-navigation .new-chat').click();
  const dialog = page.getByRole('dialog');
  const picker = dialog.getByRole('combobox');
  assert.equal(await picker.getAttribute('data-value'), projectId);
  await dialog.getByRole('button', { name: 'Create conversation', exact: true }).focus();
  await page.keyboard.press('Tab');
  assert.equal(
    await dialog
      .getByRole('button', { name: 'Close', exact: true })
      .evaluate((button) => button === document.activeElement),
    true,
  );
  await picker.click();
  await page.getByRole('option', {name:/^second-project/}).click();
  await dialog.getByRole('button', { name: 'Create conversation', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(state.sessions[0].workspace.id, secondId);
  const assignment = page.getByRole('combobox', { name: 'Conversation workspace', exact: true });
  await assignment.click();
  await page.screenshot({ path: resolve('.local/screenshots/workspace-picker.png') });
  await page.keyboard.press('Escape');
  assert.equal(await assignment.getAttribute('aria-expanded'), 'false');
  await assignment.click();
  await page.getByRole('option', { name: 'Conversations without a project', exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('.workspace-picker-trigger')?.getAttribute('data-value') === '',
  );
  assert.equal(state.sessions[0].workspace, null);
  await assignment.click();
  await page.getByRole('option', { name: 'project', exact: true }).click();
  await page.waitForFunction(
    (id) => document.querySelector('.workspace-picker-trigger')?.getAttribute('data-value') === id,
    projectId,
  );
  assert.equal(state.sessions[0].workspace.id, projectId);
  // Exercise the desktop HTML with real Markdown, not the Pi Web-only renderer.
  const original = state.sessions.find((item: any) => item.id === id);
  original.title = 'Markdown verification';
  original.messages = [
    {
      id: 'ui-user-fixture',
      role: 'user',
      status: 'committed',
      createdAt: Date.now(),
      text: '请整理一下项目进展，并列出下一步要做什么。',
    },
    {
      id: 'md-fixture',
      role: 'assistant',
      status: 'committed',
      createdAt: Date.now(),
      text: [
        '### 我目前能做什么',
        '',
        '- **读取代码**，并保留格式。',
        '- 修改源码，创建文件。',
        '',
        '```ts',
        'export const answer = 42;',
        '```',
        '',
        '| 文件 | 状态 |',
        '| --- | --- |',
        '| README.md | 已读取 |',
        '',
        '查看 [说明](https://example.test/docs)。',
      ].join('\n'),
    },
  ];
  state.activeSessionId = id;
  // A different URL fragment alone can leave the previous document and its
  // selected session alive. Reload so the renderer reads the new host snapshot.
  await page.reload({ waitUntil: 'networkidle' });
  const markdown = page.locator('.desktop-chat-markdown');
  await markdown.getByRole('heading', { name: '我目前能做什么', exact: true }).waitFor();
  assert.equal(await markdown.locator('strong').innerText(), '读取代码');
  assert.equal(await markdown.locator('ul>li').count(), 2);
  assert.match(await markdown.locator('pre').innerText(), /export const answer = 42/);
  assert.equal(await markdown.locator('table').count(), 1);
  assert.equal(
    await markdown.getByRole('link', { name: '说明', exact: true }).getAttribute('href'),
    'https://example.test/docs',
  );
  assert.equal(
    await page
      .getByRole('combobox', { name: 'Conversation workspace', exact: true })
      .getAttribute('data-value'),
    projectId,
  );
  // The context meter is a view of runtime metadata, never a new model request.
  const contextButton = page.getByRole('button', { name: /^Context usage:/ });
  const contextDialog = page.getByRole('dialog', { name: 'Context details', exact: true });
  const beforeContextInspect = submissions.length;
  assert.equal(await contextButton.innerText(), '—');
  assert.equal(await contextButton.locator('.context-ring-center').count(), 0);
  await contextButton.hover();
  await contextDialog
    .getByText('No token report yet. Usage will appear after sending a message.', { exact: true })
    .waitFor();
  assert.equal(
    (await contextButton.getAttribute('aria-label'))?.replace('Context usage: ', ''),
    '—',
  );
  await page.mouse.move(1340, 20);
  await contextDialog.waitFor({ state: 'hidden' });
  let contextSequence = 0;
  const report = {
    modelId: state.settings.provider.model,
    baseUrl: state.settings.provider.baseUrl,
    api: state.settings.provider.api,
    contextWindow: 131072,
    maxOutputTokens: 4096,
    usedTokens: 16384,
    source: 'provider',
    updatedAt: Date.now() - 5000,
    revision: 1,
    canCompact: true,
    requestEstimate: { messages: 12000, tools: 2400, system: 960 },
    lastResponse: {
      inputTokens: 15360,
      outputTokens: 1024,
      cacheReadTokens: 8192,
      reasoningTokens: null,
    },
  };
  const publishContext = (sessionId: string, usage: any) =>
    service.broadcast('domain', {
      protocolVersion: 1,
      runtimeInstanceId: 'context-ui-fixture',
      sequence: ++contextSequence,
      timestamp: new Date().toISOString(),
      type: 'context.updated',
      sessionId,
      payload: { usage },
    });
  original.contextUsage = report;
  publishContext(id, report);
  await page.waitForFunction(
    () =>
      document
        .querySelector('.context-trigger')
        ?.getAttribute('aria-label')
        ?.replace('Context usage: ', '') === '12.5%',
  );
  assert.equal(
    await page.locator('.context-ring-fill').getAttribute('stroke-dasharray'),
    '12.5 100',
  );
  await contextButton.hover();
  await contextDialog.getByText('Measured', { exact: true }).waitFor();
  await contextDialog.getByText('15,360', { exact: true }).waitFor();
  await contextDialog.getByText('8,192', { exact: false }).first().waitFor();
  await page.screenshot({ path: resolve('.local/screenshots/context-meter-light.png') });
  await contextButton.click();
  await page.mouse.move(1340, 20);
  await page.waitForTimeout(230);
  assert.equal(
    await contextDialog.isVisible(),
    true,
    'Click pins details for pointer and touch use',
  );
  await page.keyboard.press('Escape');
  await contextDialog.waitFor({ state: 'hidden' });
  const live = {
    ...report,
    usedTokens: 32768,
    source: 'estimated',
    updatedAt: report.updatedAt + 1,
    revision: 2,
  };
  publishContext(id, live);
  await page.waitForFunction(
    () =>
      document
        .querySelector('.context-trigger')
        ?.getAttribute('aria-label')
        ?.replace('Context usage: ', '') === '≈25%',
  );
  const staleRefresh = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/invoke') &&
      response.request().postDataJSON()?.method === 'get_snapshot',
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await (await staleRefresh).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  assert.equal(
    (await contextButton.getAttribute('aria-label'))?.replace('Context usage: ', ''),
    '≈25%',
    'An older disk snapshot cannot overwrite live usage',
  );
  await page
    .locator(`[data-workspace-id="${projectId}"] .project-conversation:not(.selected)`)
    .first()
    .click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('.context-trigger')
        ?.getAttribute('aria-label')
        ?.replace('Context usage: ', '') === '—',
  );
  publishContext(id, {
    ...report,
    usedTokens: 140000,
    updatedAt: report.updatedAt + 2,
    revision: 3,
  });
  await contextButton.hover();
  await contextDialog
    .getByText('No token report yet. Usage will appear after sending a message.', { exact: true })
    .waitFor();
  assert.equal(
    (await contextButton.getAttribute('aria-label'))?.replace('Context usage: ', ''),
    '—',
    'Background usage belongs to its own conversation',
  );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Markdown verification', exact: true }).click();
  await page.waitForFunction(() =>
    document
      .querySelector('.context-trigger')
      ?.getAttribute('aria-label')
      ?.replace('Context usage: ', '')
      ?.includes('106.8%'),
  );
  assert.equal(await page.locator('.context-indicator').getAttribute('data-tone'), 'critical');
  assert.equal(
    await page.locator('.context-ring-fill').getAttribute('stroke-dasharray'),
    '100 100',
  );
  const restoredReport = { ...report, updatedAt: report.updatedAt + 3, revision: 4 };
  original.contextUsage = restoredReport;
  publishContext(id, restoredReport);
  await page.waitForFunction(
    () =>
      document
        .querySelector('.context-trigger')
        ?.getAttribute('aria-label')
        ?.replace('Context usage: ', '') === '12.5%',
  );
  assert.equal(submissions.length, beforeContextInspect, 'Inspecting usage must not call a model');
  const noCache = {
    ...restoredReport,
    lastResponse: { ...report.lastResponse, cacheReadTokens: null },
    updatedAt: report.updatedAt + 4,
    revision: 5,
  };
  publishContext(id, noCache);
  await contextButton.hover();
  await contextDialog.getByText('Not reported', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  original.contextUsage = { ...restoredReport, updatedAt: report.updatedAt + 5, revision: 6 };
  publishContext(id, original.contextUsage);
  await settingsCategory('Model service');
  await page.getByRole('textbox', { name: 'Model ID', exact: true }).fill('different-model');
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await conversations();
  assert.equal(
    (await contextButton.getAttribute('aria-label'))?.replace('Context usage: ', ''),
    '—',
    'A different model must not inherit measured tokenizer usage',
  );
  await contextButton.hover();
  await contextDialog
    .getByText('Model configuration changed. Usage updates after the next request.', {
      exact: true,
    })
    .waitFor();
  await page.keyboard.press('Escape');
  await settingsCategory('Model service');
  await page.getByRole('textbox', { name: 'Model ID', exact: true }).fill(report.modelId);
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await conversations();
  assert.equal(
    (await contextButton.getAttribute('aria-label'))?.replace('Context usage: ', ''),
    '12.5%',
  );
  assert.equal(submissions.length, beforeContextInspect);
  await contextButton.click();
  await contextDialog.getByRole('button', { name: 'Compact context', exact: true }).click();
  await page.getByTitle('Stop agent', { exact: true }).waitFor();
  assert.equal(submissions.at(-1).message, '/compact');
  assert.equal(submissions.at(-1).sessionId, id);
  await page.getByTitle('Stop agent', { exact: true }).click();
  await page.getByTitle('Stop agent', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await markdown.evaluate((element) => getComputedStyle(element).fontSize), '15px');
  assert.equal(
    await page
      .locator('.project-conversation')
      .first()
      .evaluate((element) => getComputedStyle(element).fontSize),
    '12.5px',
  );
  assert.equal(
    await page
      .locator('.chat-input-textarea')
      .evaluate((element) => getComputedStyle(element).fontSize),
    '15px',
  );
  const themeTokens = [
    '--bg',
    '--bg-panel',
    '--bg-hover',
    '--bg-selected',
    '--border',
    '--text',
    '--text-muted',
    '--text-dim',
    '--accent',
    '--accent-contrast',
    '--code-bg',
    '--user-bubble-bg',
    '--tool-bg',
  ];
  assert.deepEqual(
    await page.evaluate(
      (tokens) =>
        tokens.filter(
          (token) => !getComputedStyle(document.documentElement).getPropertyValue(token).trim(),
        ),
      themeTokens,
    ),
    [],
  );
  const themeColor = (token: string) => page.evaluate((token) => {
      const probe = document.createElement('span');
      probe.style.color = `var(${token})`;
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }, token);
  assert.equal(
    await markdown.evaluate((element) => getComputedStyle(element).color),
    await themeColor('--text'),
    'Markdown body uses the active theme text color',
  );
  await page.screenshot({
    path: resolve('.local/screenshots/workspace-groups-desktop.png'),
    fullPage: true,
  });
  // Archive is reversible and restores the same conversation, project and unsent draft.
  await page.getByRole('button', { name: 'Archive Markdown verification', exact: true }).click();
  await page.getByRole('button', { name: /^Archived conversations(?: \d+)?$/ }).click();
  const archiveDialog = page.getByRole('dialog', { name: 'Archived conversations', exact: true });
  await archiveDialog.getByText('Markdown verification', { exact: true }).waitFor();
  assert.equal(
    state.sessions.some((session: any) => session.id === id),
    false,
  );
  assert.ok(archivedSessions.get(id).messages.length > 0);
  await page.screenshot({
    path: resolve('.local/screenshots/ui-upgrade-archives.png'),
    fullPage: true,
  });
  await archiveDialog
    .getByRole('button', { name: 'Restore Markdown verification', exact: true })
    .click();
  await archiveDialog.waitFor({ state: 'hidden' });
  await markdown.waitFor();
  assert.equal(state.activeSessionId, id);
  assert.equal(state.sessions.find((session: any) => session.id === id).workspace.id, projectId);
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLTextAreaElement>('.chat-input-textarea')?.value ===
      'Original conversation draft',
  );
  await settingsCategory('Appearance');
  assert.equal(await page.locator('canvas').count(), 0);
  assert.equal(await page.locator('input[type=range]:visible').count(), 3);
  assert.equal(await page.getByText('White Bear', { exact: true }).count(), 0);
  await page.screenshot({
    path: resolve('.local/screenshots/dlowapi-appearance.png'),
    fullPage: true,
  });
  await page.getByRole('combobox', { name: 'Color theme', exact: true }).selectOption('dark');
  await conversations();
  await markdown.waitFor();
  assert.equal(
    await markdown.evaluate((element) => getComputedStyle(element).color),
    await themeColor('--text'),
  );
  assert.match(
    await page.locator('.app-shell').evaluate((element) => getComputedStyle(element).backgroundImage),
    /linear-gradient/,
  );
  assert.equal(
    await page
      .locator('.desktop-composer')
      .evaluate((element) => getComputedStyle(element).backgroundColor),
    await themeColor('--bg-raised'),
  );
  assert.equal(
    await page
      .locator('.message-assistant .message-text')
      .evaluate((element) => getComputedStyle(element).backgroundColor),
    'rgba(0, 0, 0, 0)',
  );
  await page.screenshot({
    path: resolve('.local/screenshots/ui-upgrade-dark.png'),
    fullPage: true,
  });
  await contextButton.hover();
  await contextDialog.waitFor();
  await page.screenshot({ path: resolve('.local/screenshots/context-meter-dark.png') });
  await page.keyboard.press('Escape');
  await page.reload({ waitUntil: 'networkidle' });
  await markdown.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');

  // Display controls operate on the real built UI; the host model config is untouched.
  const providerBeforeAppearance = JSON.stringify(state.settings.provider);
  const setTheme = async (theme: 'light' | 'dark') => {
    await settingsCategory('Appearance');
    await page.getByRole('combobox', { name: 'Color theme', exact: true }).selectOption(theme);
  };
  for (const palette of ['Black & white', 'Blue']) {
    await settingsCategory('Appearance');
    await page.getByRole('radio', { name: palette, exact: true }).check();
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(theme);
      await settingsCategory('Model service');
      // Measure the enabled Save action; its idle disabled state is intentionally muted.
      const providerName = page.getByRole('textbox', { name: 'Provider name', exact: true });
      await providerName.fill((await providerName.inputValue()).trim() + ' ');
      await page.locator('.provider-save-bar .button:not(:disabled)').waitFor();
      const contrast = await page
        .locator('.settings-workspace .model-management')
        .evaluate((element) => {
          function luminance(color: string): number {
            const rgb = color
              .match(/[\d.]+/g)!
              .slice(0, 3)
              .map(Number)
              .map((value) => {
                const channel = value / 255;
                return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
              });
            return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
          }
          function ratio(a: string, b: string): number {
            const values = [luminance(a), luminance(b)].sort((a, b) => b - a);
            return (values[0] + 0.05) / (values[1] + 0.05);
          }
          const control = element.querySelector<HTMLSelectElement>(
            '.provider-connection-fields .select-trigger',
          )!;
          const field = getComputedStyle(control);
          const help = getComputedStyle(element.querySelector('.model-use-row small')!);
          const label = getComputedStyle(element.querySelector('.model-field > span')!);
          const button = getComputedStyle(element.querySelector('.provider-save-bar .button')!);
          function color(token: string): string {
            const probe = document.createElement('span');
            probe.style.color = `var(${token})`;
            element.append(probe);
            const value = getComputedStyle(probe).color;
            probe.remove();
            return value;
          }
          const bg = color('--bg');
          return {
            help: ratio(help.color, bg),
            label: ratio(label.color, bg),
            field: ratio(field.color, field.backgroundColor),
            border: ratio(field.borderTopColor, field.backgroundColor),
            button: ratio(button.color, button.backgroundColor),
            fieldHeight: control.getBoundingClientRect().height,
            helpSize: parseFloat(help.fontSize),
          };
        });
      assert.ok(contrast.help >= 4.5, `${palette}/${theme}: help text contrast ${contrast.help}`);
      assert.ok(contrast.label >= 4.5, `${palette}/${theme}: label contrast ${contrast.label}`);
      assert.ok(contrast.field >= 4.5, `${palette}/${theme}: field contrast ${contrast.field}`);
      assert.ok(
        contrast.border >= 3,
        `${palette}/${theme}: field border contrast ${contrast.border}`,
      );
      assert.ok(contrast.button >= 4.5, `${palette}/${theme}: button contrast ${contrast.button}`);
      assert.ok(contrast.fieldHeight >= 42);
      assert.ok(contrast.helpSize >= 13);
      await page.screenshot({
        path: resolve(
          `.local/screenshots/readability-${palette === 'Blue' ? 'blue' : 'mono'}-${theme}.png`,
        ),
      });
    }
  }
  await settingsCategory('Appearance');
  await page.getByRole('radio', { name: 'Black & white', exact: true }).check();
  await page.getByRole('combobox', { name: 'Interface font', exact: true }).selectOption('serif');
  await page.getByRole('slider', { name: 'Interface font size', exact: true }).focus();
  await page.keyboard.press('End');
  await page.getByRole('slider', { name: 'Conversation font size', exact: true }).focus();
  await page.keyboard.press('End');
  await conversations();
  await markdown.waitFor();
  assert.equal(await markdown.evaluate((element) => getComputedStyle(element).fontSize), '24px');
  assert.equal(await composer.evaluate((element) => getComputedStyle(element).fontSize), '24px');
  assert.match(await markdown.evaluate((element) => getComputedStyle(element).fontFamily), /Iowan/);
  assert.doesNotMatch(
    await markdown
      .locator('code')
      .first()
      .evaluate((element) => getComputedStyle(element).fontFamily),
    /Iowan/,
  );
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
    '18px',
  );
  await page.reload({ waitUntil: 'networkidle' });
  await markdown.waitFor();
  assert.equal(await markdown.evaluate((element) => getComputedStyle(element).fontSize), '24px');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.palette), 'monochrome');
  assert.equal(JSON.stringify(state.settings.provider), providerBeforeAppearance);

  // Display preferences synchronize across workbench windows without touching the host.
  const sibling = await page.context().newPage();
  await sibling.goto(page.url(), { waitUntil: 'networkidle' });
  await sibling.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  await settingsCategory('Appearance');
  await page.getByRole('button', { name: 'Reset colors and fonts', exact: true }).click();
  await sibling.waitForFunction(
    () => getComputedStyle(document.documentElement).fontSize === '15px',
  );
  assert.equal(
    await sibling
      .locator('.chat-input-textarea')
      .evaluate((element) => getComputedStyle(element).fontSize),
    '15px',
  );
  await sibling.close();

  // Large text must still fit both settings pages in a narrow window.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('slider', { name: 'Interface font size', exact: true }).focus();
  await page.keyboard.press('End');
  await page.getByRole('slider', { name: 'Conversation font size', exact: true }).focus();
  await page.keyboard.press('End');
  for (const tab of ['appearance', 'settings']) {
    if (tab === 'settings') {
      await settingsCategory('Model service');
    }
    assert.equal(
      await page
        .locator(`.settings-workspace .page-${tab}`)
        .evaluate((element) => element.scrollWidth > element.clientWidth),
      false,
    );
    await page.screenshot({ path: resolve(`.local/screenshots/readability-mobile-${tab}.png`) });
  }
  await conversations();
  await contextButton.click();
  await contextDialog.waitFor();
  const contextBounds = await contextDialog.boundingBox();
  assert.ok(contextBounds && contextBounds.x >= 11 && contextBounds.x + contextBounds.width <= 379);
  await page.screenshot({ path: resolve('.local/screenshots/context-meter-mobile.png') });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1380, height: 950 });
  await settingsCategory('Appearance');
  await page.getByRole('button', { name: 'Reset colors and fonts', exact: true }).click();

  // Corrupt/unsupported display preferences safely recover to readable defaults.
  await page.evaluate(() =>
    localStorage.setItem(
      'dlow-appearance-v1',
      '{"font":"invalid","uiFontSize":900,"chatFontSize":null}',
    ),
  );
  await page.reload({ waitUntil: 'networkidle' });
  await markdown.waitFor();
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
    '15px',
  );
  assert.equal(await markdown.evaluate((element) => getComputedStyle(element).fontSize), '15px');
  await settingsCategory('Appearance');
  await setTheme('dark');
  await page.screenshot({ path: resolve('.local/screenshots/readability-appearance-dark.png') });

  // A storage failure must report temporary application rather than claiming a saved setting.
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new Error('Fixture storage unavailable');
    };
  });
  await page.getByRole('combobox', { name: 'Interface font', exact: true }).selectOption('mono');
  await page
    .getByRole('status')
    .getByText('Applied for now, but could not save appearance preferences on this device.', {
      exact: true,
    })
    .waitFor();
  await page.reload({ waitUntil: 'networkidle' });

  await settingsCategory('Appearance');
  await page.getByRole('combobox', { name: 'Color theme', exact: true }).selectOption('auto');
  await conversations();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  state.settings.language = 'zh';
  await page.reload({ waitUntil: 'networkidle' });
  await page
    .locator('.desktop-chat-markdown')
    .getByRole('button', { name: '复制', exact: true })
    .waitFor();
  await openSettings(page);
  await page.getByRole('navigation', { name: '设置分类', exact: true }).getByRole('button', { name: '内置工具', exact: true }).click();
  assert.equal(await page.getByRole('checkbox', { name: 'Codex 电脑控制', exact: true }).isChecked(), true);
  await page.getByRole('button', { name: '检测安装', exact: true }).click();
  await page.getByText('已检测到 Codex 电脑控制组件。', { exact: false }).waitFor();
  await page.screenshot({ path: resolve('.local/screenshots/codex-computer-use-zh.png') });
  await page
    .getByRole('navigation', { name: '设置分类', exact: true })
    .getByRole('button', { name: '外观', exact: true })
    .click();
  await page.getByRole('combobox', { name: '界面主题', exact: true }).selectOption('dark');
  await page.getByRole('radio', { name: '黑白', exact: true }).check();
  await page.screenshot({ path: resolve('.local/screenshots/readability-appearance-zh.png') });
  await page
    .getByRole('navigation', { name: '设置分类', exact: true })
    .getByRole('button', { name: '技能', exact: true })
    .click();
  await page.getByRole('heading', { name: '文档整理', exact: true }).waitFor();
  await page.screenshot({ path: resolve('.local/screenshots/skills-library-zh-dark.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const narrowSkill = await page.locator('.skill-card').first().boundingBox();
  const narrowMode = await page.locator('.skill-card select').first().boundingBox();
  assert.ok(narrowSkill && narrowMode && narrowMode.x >= narrowSkill.x && narrowMode.x + narrowMode.width <= narrowSkill.x + narrowSkill.width + 1);
  await page.screenshot({ path: resolve('.local/screenshots/skills-library-narrow.png') });
  await page.setViewportSize({ width: 1380, height: 950 });
  await page
    .getByRole('navigation', { name: '设置分类', exact: true })
    .getByRole('button', { name: '常规', exact: true })
    .click();
  await page.screenshot({ path: resolve('.local/screenshots/settings-categories-general-zh.png') });
  await page.getByRole('button', { name: '返回工作台', exact: true }).click();
  await page.getByRole('button', { name: /^上下文占用:/ }).hover();
  await page.getByRole('dialog', { name: '上下文详情', exact: true }).waitFor();
  await page
    .getByRole('dialog', { name: '上下文详情', exact: true })
    .getByRole('button', { name: '压缩上下文', exact: true })
    .waitFor();
  await page.screenshot({ path: resolve('.local/screenshots/context-meter-zh.png') });
  await page.keyboard.press('Escape');
  await openSettings(page);
  await page
    .getByRole('navigation', { name: '设置分类', exact: true })
    .getByRole('button', { name: '模型服务', exact: true })
    .click();
  await page.locator('.settings-workspace .page').evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.screenshot({ path: resolve('.local/screenshots/readability-settings-zh.png') });
  await page.locator('.settings-workspace .page').evaluate((element) => {
    const section = element.querySelector<HTMLElement>(
      '.advanced-model-fields .settings-subheading',
    )!;
    element.scrollTop +=
      section.getBoundingClientRect().top - element.getBoundingClientRect().top - 24;
  });
  await page.screenshot({ path: resolve('.local/screenshots/readability-model-fields-zh.png') });
  await page
    .getByRole('navigation', { name: '设置分类', exact: true })
    .getByRole('button', { name: '外观', exact: true })
    .click();
  await page.getByRole('combobox', { name: '界面主题', exact: true }).selectOption('auto');
  state.settings.language = 'en';
  await page.setViewportSize({ width: 420, height: 720 });
  await page.goto((await service.open()).replace('index.html', 'index.html?view=panel'), {
    waitUntil: 'networkidle',
  });
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({
    path: resolve('.local/screenshots/ui-upgrade-panel.png'),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto((await service.open()).replace('index.html', 'index.html'), {
    waitUntil: 'networkidle',
  });
  await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  await page.screenshot({
    path: resolve('.local/screenshots/ui-upgrade-mobile.png'),
    fullPage: true,
  });
  await page
    .getByRole('button', { name: 'Close sidebar', exact: true })
    .click({ position: { x: 380, y: 100 } });
  await page.screenshot({
    path: resolve('.local/screenshots/ui-upgrade-mobile-chat.png'),
    fullPage: true,
  });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1380, height: 950 });
  // Check the web client after a reload: grouping comes from the saved host snapshot.
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: '我目前能做什么', exact: true }).waitFor();
  assert.equal(
    await page.locator(`[data-workspace-id="${projectId}"] .project-conversation`).count(),
    3,
  );
  await page.screenshot({
    path: resolve('.local/screenshots/workspace-groups-web.png'),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press('Control+n');
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  await page
    .getByRole('button', { name: 'New conversation in second-project', exact: true })
    .click();
  assert.equal(state.sessions[0].workspace.id, secondId);
  await page.locator('.session-sidebar-open').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.session-sidebar-open').count(), 0);
  await openConversationResource(page, 'Project files');
  await page.locator('.session-sidebar-open').waitFor({ state: 'hidden' });
  await page.getByText('No files in this folder.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'demo.ts', exact: true }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: resolve('.local/screenshots/workspace-mobile.png'),
    fullPage: true,
  });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
  assert.equal(expectedFailures, 0);
  console.log(
    JSON.stringify({
      passed: true,
      realFileEdit: true,
      staleReadsIgnored: true,
      gitDiff: true,
      upstreamModelSelector: true,
      upstreamFileAutocomplete: true,
      settingsPersisted: true,
      groupedConversations: true,
      desktopMarkdown: true,
      workspacePicker: true,
      responsive: true,
      nativeComposer: true,
      nativeSendCancelAttachmentsAndRetry: true,
      lightAndDarkTokens: true,
    }),
  );
} finally {
  await browser.close();
  await service.close();
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
}
