import { openSettings, openConversationResource } from './helpers/navigation.ts';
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
  if (method === 'workspace_action') return [];
  if (method === 'test_connection') return { models: ['gpt-6.1-sol'] };
  throw new Error('Unexpected isolated design fixture method: ' + method);
});
const resources = resolve('apps/desktop/resources');
const metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', metadata.executable),
  headless: true,
});
state.settings.language = 'en';
state.sessions[0].workspace = null;
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    if (!localStorage.getItem('pi-theme')) localStorage.setItem('pi-theme', 'light');
    document.addEventListener(
      'DOMContentLoaded',
      () => (document.documentElement.dataset.nativeChrome = 'mac'),
    );
  });
  await page.goto(await service.open());
  await page.locator('.chat-input-textarea').waitFor();
  const aligned = async () => {
    const frame = await page.locator('.topbar').boundingBox();
    const toggle = await page.locator('.sidebar-mobile-toggle').boundingBox();
    assert(frame && toggle);
    assert.equal(frame.height, 48);
    assert.ok(Math.abs(toggle.y + toggle.height / 2 - frame.y - frame.height / 2) < 1);
    const controls = await page.locator('.topbar-right > button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const r = button.getBoundingClientRect();
        return { right: r.right, center: r.y + r.height / 2 };
      }),
    );
    assert(
      controls.every(
        (button) =>
          Math.abs(button.center - frame.y - frame.height / 2) < 1 && button.right <= 1280,
      ),
    );
  };
  await aligned();
  assert.equal(await page.locator('.topbar .engine-status').count(), 0);
  assert.equal(await page.locator('.topbar .conversation-resources-trigger').count(), 0);
  assert.equal(await page.locator('.topbar-right > button').count(), 1);
  await page.locator('.sidebar-mobile-toggle').click();
  assert.equal(await page.locator('.sidebar').isVisible(), false);
  await aligned();
  await page.locator('.sidebar-mobile-toggle').click();
  assert.equal(await page.locator('.sidebar').isVisible(), true);
  state.runtime = { state: 'failed' };
  service.broadcast('host-changed', {});
  await page.locator('.runtime-pill.failed').waitFor();
  state.runtime = { state: 'stopped' };
  service.broadcast('host-changed', {});
  await page.locator('.runtime-pill.failed').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'More tools' }).click();
  await page.locator('.engine-status > summary').click();
  await page.locator('.engine-status-popover').waitFor();
  await page.locator('.engine-status-popover button').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => {
    const r = document.querySelector('.sidebar-tools-popover')?.getBoundingClientRect();
    return r && r.top >= 0 && r.bottom <= innerHeight + 1;
  });
  await page.keyboard.press('Escape');
  state.sessions[0].workspace = projects[0];
  service.broadcast('host-changed', {});
  const resourcesButton = page.getByRole('button', { name: 'Conversation resources', exact: true });
  await resourcesButton.waitFor();
  await resourcesButton.click();
  await page.getByRole('button', { name: 'Attachments and outputs', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  state.activeSessionId = 'design';
  service.broadcast('host-changed', {});
  await page.locator('.message-assistant').first().waitFor();
  assert.equal(await page.locator('.toolbar-title').isVisible(), true);
  await mkdir(resolve('.local/unified-titlebar-20261203'), { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: resolve('.local/unified-titlebar-20261203/light.png') });
  await openSettings(page);
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('combobox', { name: 'Color theme', exact: true }).selectOption('dark');
  await page.getByRole('button', { name: 'Back to workbench' }).first().click();
  await aligned();
  await page.screenshot({ path: resolve('.local/unified-titlebar-20261203/dark.png') });
  for (const width of [390, 760, 940, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    assert.ok(
      await page
        .locator('.side-panel-launcher')
        .evaluate((el) => el.getBoundingClientRect().right <= innerWidth),
    );
  }
  assert.equal(calls.includes('send_message'), false);
  assert.deepEqual(errors, []);
  console.log(
    'Unified toolbar: 48px shared baseline, sidebar control, contextual resources, engine access, actual failure state, light/dark and narrow layout passed.',
  );
} finally {
  await browser.close();
  await service.close();
}
