import { openSettings, openConversationResource } from './helpers/navigation.ts';
import { checkNativeSurface } from './helpers/native-surface.ts';
/** Built product UI against explicit isolated fixtures. No model calls, user credentials, or user data. */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';

const now = Date.now();
const projects = [
  { id: 'app', name: 'DLOWAPI', root: '/fixture/dlowapi', commands: true },
  { id: 'web', name: 'Website', root: '/fixture/website', commands: false },
  { id: 'notes', name: 'Research notes', root: '/fixture/notes', commands: false },
];
const message = (id: string, role: string, text: string) => ({
  id,
  role,
  text,
  createdAt: now,
  status: 'committed',
});
const tool = (
  id: string,
  name: string,
  text: string,
  durationMs: number,
  status = 'completed',
) => ({
  ...message(id, 'tool', text),
  tool: { callId: id, name, status, startedAt: now, completedAt: now + durationMs, durationMs },
});
const chat = [
  message('question', 'user', '帮我梳理这个项目，让工作台的布局更轻盈一些。'),
  message('intro', 'assistant', '我会先查看项目结构和界面实现，找出最值得调整的部分。'),
  tool(
    'read',
    'read',
    'src/app.tsx · 1,672 lines\nWorkbench, navigation and conversation components.',
    280,
  ),
  tool(
    'search',
    'bash',
    'Found 12 layout rules in 4 stylesheets.\nAll results belong to the desktop renderer.',
    860,
  ),
  message(
    'answer',
    'assistant',
    '## 给想法，留出更多空间\n\n建议从三个地方开始，让操作更顺手，也让内容更容易阅读。\n\n- **收拢导航**：把项目和对话放在一起，减少视线往返。\n- **突出当前任务**：让工具执行过程保持清楚，完成后收成一行。\n- **统一阅读节奏**：正文、输入框和执行记录共用同一条对齐线。\n\n接下来可以先调整主界面，再把同一套细节延伸到设置和侧面板。',
  ),
];
const state: any = {
  appVersion: '0.4.0',
  settings: {
    provider: {
      baseUrl: 'https://example.test/v1',
      model: 'gpt-6.1-sol',
      hasApiKey: true,
      reasoning: 'medium',
    },
    language: 'zh',
    petSize: 160,
    reducedMotion: true,
    activeSkin: 'dlow.white-bear',
    capabilities: { office: true, browser: true, local: true, computer: false },
  },
  workspaces: projects,
  sessions: [
    {
      id: 'welcome',
      title: '',
      isDraft: true,
      workspace: projects[0],
      messages: [],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'design',
      title: '让工作台更轻盈',
      workspace: projects[0],
      messages: chat,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'docs',
      title: '整理产品文档',
      workspace: projects[0],
      messages: [],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'site',
      title: '首页的下一版设计',
      workspace: projects[1],
      messages: [],
      createdAt: now,
      updatedAt: now,
    },
  ],
  activeSessionId: 'welcome',
  archivedSessions: [],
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
const calls: string[] = [];
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method, args) => {
  calls.push(method);
  if (method === 'get_snapshot') return state;
  if (method === 'lease') return {};
  if (method === 'get_transcript') return [];
  if (method === 'select_session') {
    state.activeSessionId = args.id;
    return null;
  }
  if (method === 'select_workspace') {
    state.sessions.find((s: any) => s.id === args.sessionId).workspace =
      projects.find((p) => p.id === args.workspaceId) ?? null;
    return null;
  }
  if (method === 'workspace_action') {
    const path = 'example-with-a-very-long-file-name-'.repeat(4) + '.ts';
    if (args.action === 'workspace_files') return [{ name: path, path, directory: false, symlink: false }];
    if (args.action === 'workspace_read') return { path, text: 'const value = 1;', revision: 'fixture' };
    if (args.action === 'workspace_git') return { available: true, files: [] };
    return [];
  }
  if (method === 'test_connection') return { models: ['gpt-6.1-sol'] };
  throw new Error('Unexpected isolated design fixture method: ' + method);
});
const resources = resolve('apps/desktop/resources');
const metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', metadata.executable),
  headless: true,
});
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    reducedMotion: 'reduce',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  await checkNativeSurface(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (!localStorage.getItem('pi-theme')) localStorage.setItem('pi-theme', 'light');
  });
  const url = await service.open();
  await page.goto(url);
  await page.locator('.chat-layout.is-empty').waitFor();
  await mkdir(resolve('.local/screenshots'), { recursive: true });
  const shot = async (name: string) => {
    await page.mouse.move(1270, 890);
    await page.screenshot({ path: resolve(`.local/screenshots/refined-${name}.png`) });
  };
  const theme = async (palette: string, mode: string) => {
    await page.evaluate(
      ({ palette, mode }) => {
        localStorage.setItem('pi-theme', mode);
        localStorage.setItem(
          'dlow-appearance-v1',
          JSON.stringify({ palette, font: 'system', uiFontSize: 15, chatFontSize: 15 }),
        );
      },
      { palette, mode },
    );
    await page.reload();
    await page.locator('.chat-input-textarea').waitFor();
  };
  const withinViewport = async () => {
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'No horizontal window overflow',
    );
    const boxes = await page
      .locator('.desktop-composer, .chat-composer-send, .chat-composer-stop, .chat-input-controls')
      .evaluateAll((elements) =>
        elements.map((element) => element.getBoundingClientRect().toJSON()),
      );
    for (const box of boxes)
      assert(
        box.x >= 0 && box.right <= (await page.evaluate(() => innerWidth)) + 1,
        'Composer controls fit the window',
      );
  };
  await shot('welcome-light');
  await page.setViewportSize({ width: 940, height: 600 });
  await withinViewport();
  const geometry = await page.evaluate(() => {
    const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const area = rect('.workbench-body');
    const scene = rect('.morning-light');
    const workspace = rect('.composer-footer .workspace-picker-trigger');
    const permissions = rect('.composer-footer .access-mode-trigger');
    return {
      covers: scene.width === area.width && scene.height === area.height,
      inline: workspace.right <= permissions.left && workspace.bottom > permissions.top,
      below: workspace.top > rect('.desktop-composer').bottom,
    };
  });
  assert.deepEqual(geometry, { covers: true, inline: true, below: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await theme('monochrome', 'dark');
  await shot('welcome-dark');
  await theme('blue', 'light');
  await shot('welcome-blue-light');
  await theme('blue', 'dark');
  await shot('welcome-blue-dark');
  await theme('monochrome', 'light');
  // Suggestions fill the existing editor, never issue a model request.
  await page.getByRole('button', { name: /起草文档/ }).click();
  assert.match(await page.locator('.chat-input-textarea').inputValue(), /文档/);
  await page.locator('.chat-input-textarea').fill('保留这个草稿');
  await page.locator('.sidebar-mobile-toggle').click();
  assert.equal(await page.locator('.sidebar').isVisible(), false);
  await page.locator('.sidebar-mobile-toggle').click();
  assert.equal(await page.locator('.chat-input-textarea').inputValue(), '保留这个草稿');
  const search = page.getByRole('searchbox', { name: '搜索对话' });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  assert(await search.evaluate((el) => el === document.activeElement));
  await search.fill('文档');
  assert.equal(await page.locator('.project-conversation').count(), 1);
  await search.fill('no-such-conversation');
  await page.getByText('没有匹配的对话', { exact: true }).waitFor();
  await search.press('Escape');
  // Workspace selection still reaches the host from the composer header.
  await page.getByRole('combobox', { name: '对话工作空间' }).click();
  await page.getByRole('option', { name: 'Website', exact: true }).click();
  await page.getByRole('combobox', { name: '对话工作空间' }).filter({ hasText: 'Website' }).waitFor();
  assert.equal(state.sessions[0].workspace.id, 'web');
  await page.getByRole('button', { name: '让工作台更轻盈', exact: true }).click();
  const group = page.locator('.tool-group');
  await group.waitFor();
  assert.equal(await group.getAttribute('open'), null, 'Tool groups default to one collapsed line');
  assert((await group.boundingBox())!.height <= 34, 'Collapsed tools leave no blank output area');
  assert.equal(await page.locator('.message-tool .message-avatar, .message-author').count(), 0);
  await group.locator(':scope > summary').click();
  assert.equal(await page.locator('.tool-step').count(), 2);
  assert.equal(
    await page.locator('.tool-step[open]').count(),
    0,
    'Expanding a group does not dump outputs',
  );
  await page.locator('.tool-step > summary').first().click();
  assert.equal(await page.locator('.tool-step[open]').count(), 1);
  await shot('conversation-light-expanded');
  await page.locator('.message-user').hover();
  await page.getByRole('button', { name: '编辑消息', exact: true }).click();
  assert.equal(await page.locator('.chat-input-textarea').inputValue(), chat[0].text);
  assert.equal(calls.includes('send_message'), false);
  await page.locator('.message-assistant').last().hover();
  await page.getByRole('button', { name: '复制消息', exact: true }).last().click();
  const copiedText = await page.evaluate(() => navigator.clipboard.readText());
  // Windows clipboard APIs represent line breaks as CRLF.
  assert.equal(copiedText.replace(/\r\n/g, '\n'), chat.at(-1)!.text);
  await theme('monochrome', 'dark');
  await shot('conversation-dark');
  await page.locator('.tool-group > summary').click();
  await shot('conversation-dark-expanded');
  // Narrow desktop side tools automatically reclaim navigation width and preserve the draft.
  await page.setViewportSize({ width: 1180, height: 800 });
  await page.locator('.chat-input-textarea').fill('侧面板切换时保留');
  await page.locator('.side-panel-launcher').click();
  await page.locator('.workbench-side-panel').waitFor();
  assert.equal(await page.locator('.sidebar').isVisible(), false);
  assert((await page.locator('.page-chat').boundingBox())!.width >= 400);
  await shot('side-panel-dark');
  await page.getByRole('button', { name: '关闭「新标签页」标签页', exact: true }).click();
  assert.equal(await page.locator('.sidebar').isVisible(), true);
  assert.equal(await page.locator('.chat-input-textarea').inputValue(), '侧面板切换时保留');
  // Failed, running, interrupted and legacy outputs never receive fake success/timing.
  state.sessions[1].messages = [
    ...chat.slice(0, 2),
    tool('ok', 'read', 'Read 4 source files.', 300),
    tool('bad', 'bash', 'Exit code 1: expected fixture failure.', 700, 'failed'),
    {
      ...message('live', 'tool', ''),
      tool: { callId: 'live', name: 'bash', status: 'running', startedAt: now },
    },
  ];
  state.run = { id: 'test-run', sessionId: 'design', status: 'running' };
  service.broadcast('host-changed', {});
  await page.locator('.tool-group[data-running="true"]').waitFor();
  const row = page.locator('.conversation-row.selected');
  const indicator = row.locator('.conversation-running-indicator');
  await indicator.waitFor();
  const indicatorBounds = await indicator.evaluate(dot => {
    const icon = dot.getBoundingClientRect();
    const row = dot.closest('.conversation-row')!.getBoundingClientRect();
    return { right: row.right - icon.right, center: Math.abs(icon.y + icon.height / 2 - row.y - row.height / 2) };
  });
  assert(Math.abs(indicatorBounds.right - 12) < 0.5 && indicatorBounds.center < 0.5,
    `The runtime indicator owns the row's trailing edge: ${JSON.stringify(indicatorBounds)}`);
  await row.hover();
  assert.equal(await indicator.evaluate(dot => getComputedStyle(dot).opacity), '0', 'Actions replace the run indicator on hover');
  await page.mouse.move(1000, 500);

  await page.getByText('1 个进行中 · 1 个已完成', { exact: true }).waitFor();
  await page.getByText('1 个失败', { exact: true }).waitFor();
  await page.locator('.tool-group > summary').click();
  await shot('tools-running-and-failed');
  state.run = null;
  service.broadcast('host-changed', {});
  await page.locator('.tool-group[data-running="false"]').waitFor();
  assert.equal(
    await page.locator('.tool-step[data-status="interrupted"]').count(),
    1,
    'A crashed run cannot remain visually running',
  );
  state.sessions[1].messages = [...chat.slice(0, 2), message('old', 'tool', 'Legacy tool output')];
  service.broadcast('host-changed', {});
  await page.locator('.tool-step[data-status="unknown"]').waitFor({ state: 'attached' });
  await page.locator('.tool-group > summary').click();
  assert.equal(await page.locator('.tool-group time').count(), 0);
  assert.equal(await page.locator('.tool-step[data-status="unknown"]').count(), 1);
  // The menu owns model refresh; opening settings or returning preserves drafts.
  await page.getByRole('button', { name: '输入框选项', exact: true }).click();
  await page.getByRole('button', { name: '刷新模型列表', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await openSettings(page);
  await shot('settings-dark');
  await page.getByRole('button', { name: '返回工作台', exact: true }).click();
  state.settings.language = 'en';
  service.broadcast('host-changed', {});
  await page.locator('.sidebar-tools').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await withinViewport();
  await shot('mobile-conversation');
  await page.locator('.sidebar-mobile-toggle').click();
  await page.getByRole('button', { name: 'Search conversations', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search conversations', exact: true }).waitFor();
  await page.getByRole('searchbox', { name: 'Search conversations', exact: true }).press('Escape');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.sidebar').isVisible(), false);
  state.activeSessionId = 'welcome';
  service.broadcast('host-changed', {});
  await page.locator('.chat-layout.is-empty').waitFor();
  await withinViewport();
  await shot('mobile-welcome');

  // A docked tool can make the chat far narrower than the desktop viewport.
  state.settings.provider.hasApiKey = false;
  state.settings.provider.model = 'a-long-model-identifier-for-the-composer';
  state.sessions[0].workspace = { ...projects[1], name: 'A project with a long workspace name' };
  await page.setViewportSize({ width: 940, height: 520 });
  await page.reload();
  await page.locator('.welcome-connect-cta').waitFor();
  const editor = page.locator('.chat-input-textarea');
  const draft = 'A line in a long draft\n'.repeat(18);
  const assertComposerFit = async () => {
    const result = await page.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const area = rect('.workbench-body');
      const model = rect('.desktop-model-control > button');
      const workspace = rect('.composer-footer .workspace-picker-trigger');
      const permissions = rect('.composer-footer .access-mode-trigger');
      return {
        model: model.right <= rect('.reasoning-trigger').left + 1,
        actions: workspace.right <= permissions.left + 1 && workspace.bottom > permissions.top,
        visible: permissions.bottom <= area.bottom + 1 && rect('.desktop-composer').top >= area.top,
      };
    });
    assert.deepEqual(result, { model: true, actions: true, visible: true });
  };
  await editor.fill(draft);
  await assertComposerFit();
  await page.locator('.side-panel-launcher').click();
  await page.locator('.new-side-tab').waitFor();
  const splitter = page.locator('.side-panel-resize');
  const grip = (await splitter.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 60);
  await page.mouse.down();
  await page.mouse.move(120, grip.y + 60, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('.page-chat')?.clientWidth === 400);
  await assertComposerFit();
  await splitter.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.page-chat')?.clientWidth === 432);
  await page.keyboard.press('Control+k');
  await page.waitForFunction(() => document.activeElement?.matches('.session-search input'));
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.locator('.session-sidebar-backdrop').waitFor({ state: 'detached' });
  assert(await page.locator('.sidebar').isVisible());
  await page.setViewportSize({ width: 760, height: 520 });
  assert(await page.evaluate(() => {
    const area = document.querySelector('.workbench-body')!.getBoundingClientRect();
    const panel = document.querySelector('.workbench-side-panel')!.getBoundingClientRect();
    return panel.top === area.top && panel.bottom === area.bottom;
  }), 'Full-width tools start immediately below the shared toolbar');
  await page.setViewportSize({ width: 940, height: 520 });
  assert.equal(await editor.inputValue(), draft);
  await editor.fill('');
  await openConversationResource(page, 'Project files');
  await page.locator('.workspace-file-list button').first().click();
  await page.locator('.workspace-source').waitFor();
  assert(await page.evaluate(() => {
    const area = document.querySelector('.workspace-editor')!;
    const save = area.querySelector('.primary')!.getBoundingClientRect();
    return area.clientWidth > 260 && area.scrollWidth <= area.clientWidth &&
      save.right <= area.getBoundingClientRect().right;
  }), 'The source editor and save action fit beside a docked tool');

  await page.setViewportSize({ width: 360, height: 520 });
  await page.goto((await service.open()).replace('index.html', 'index.html?view=panel'));
  await page.locator('.welcome-connect-cta').waitFor();
  await assertComposerFit();
  assert(await page.locator('.panel-navigation').evaluate(nav =>
    nav.scrollWidth <= nav.clientWidth && [...nav.querySelectorAll('button')].every(button => {
      const bounds = button.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight;
    })), 'Every quick chat destination is reachable');
  assert.equal(calls.includes('send_message'), false);
  assert.deepEqual(errors, []);
  console.log(
    'Design UI: four theme variants, two-level tool folding, failure/live/legacy states, copy/edit, search, workspace picker, responsive side tools, drafts and mobile passed. All host data are explicit fixtures.',
  );
} finally {
  await browser.close();
  await service.close();
}
