import { openConversationResource } from './helpers/navigation.ts';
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
    if (!localStorage.getItem('dlow-appearance-v1'))
      localStorage.setItem(
        'dlow-appearance-v1',
        JSON.stringify({
          palette: 'blue',
          font: 'system',
          uiFontSize: 15,
          chatFontSize: 15,
          backdrop: 'ocean',
          backdropStrength: 'soft',
        }),
      );
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.dataset.nativeChrome = 'mac';
    });
  });
  await page.goto(await service.open());
  await page.locator('.chat-input-textarea').waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('.rail-primary .rail-button').count(), 2);
  assert.equal(
    await page
      .locator('.sidebar .rail-primary')
      .getByRole('button', { name: '工作空间', exact: true })
      .count(),
    0,
  );
  assert.equal(await page.locator('.sidebar .project-disclosure').count(), 0);
  assert.equal(
    await page
      .locator('.sidebar .rail-primary .rail-button')
      .first()
      .evaluate((el) => el.getBoundingClientRect().height >= 38),
    true,
  );
  assert(
    await page
      .locator('.sidebar-brand-header')
      .evaluate((el) => el.getBoundingClientRect().top < 60),
  );
  const initial = await page.locator('.canvas-backdrop').evaluate((el) => ({
    image: getComputedStyle(el).backgroundImage,
    opacity: getComputedStyle(el).opacity,
    parent: getComputedStyle(el.parentElement!).opacity,
  }));
  assert.equal(initial.opacity, '0.34');
  assert.equal(initial.parent, '1');
  await page.getByRole('button', { name: '让工作台更轻盈', exact: true }).click();
  await page.locator('.message-assistant').first().waitFor();
  assert.deepEqual(
    await page.locator('.canvas-backdrop').evaluate((el) => ({
      image: getComputedStyle(el).backgroundImage,
      opacity: getComputedStyle(el).opacity,
      parent: getComputedStyle(el.parentElement!).opacity,
    })),
    initial,
  );
  await mkdir(resolve('.local/sidebar-backdrop-20261203'), { recursive: true });
  await page.screenshot({
    path: resolve('.local/sidebar-backdrop-20261203/conversation-light.png'),
  });
  await page.getByRole('button', { name: '按工作目录分组', exact: true }).click();
  assert((await page.locator('.project-disclosure').count()) > 0);
  await page.getByRole('button', { name: '按工作目录分组', exact: true }).click();
  await page.keyboard.press('Meta+k');
  const search = page.getByRole('searchbox', { name: '搜索对话' });
  await search.fill('Website');
  assert.equal(await page.locator('.project-conversation').count(), 1);
  await search.press('Escape');
  assert.equal(await search.count(), 0);
  const settingsBefore = JSON.stringify(state.settings.provider);
  const appearance = async () => {
    await page.getByRole('button', { name: '更多工具' }).click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
  };
  const back = async () => {
    await page.getByRole('button', { name: '返回工作台', exact: true }).first().click();
  };
  // Each preset must resolve to a distinct local asset and survive a reload.
  const designs = new Set<string>();
  for (const [id, name] of [
    ['ocean', '晴日海湾'],
    ['ripples', '浅海晨光'],
    ['shallows', '蔚蓝浅滩'],
    ['light', '浮光'],
    ['swell', '日光海浪'],
  ]) {
    await appearance();
    await page.getByRole('radio', { name, exact: true }).focus();
    await page.keyboard.press('Space');
    await page.reload();
    const backdrop = page.locator('.canvas-backdrop');
    await backdrop.waitFor();
    assert.equal(await page.locator('html').getAttribute('data-backdrop'), id);
    const url = await backdrop.evaluate(async (el) => {
      const css = getComputedStyle(el);
      const image = new Image();
      image.src = css.backgroundImage.slice(5, -2);
      await image.decode();
      return image.src;
    });
    assert.equal(new URL(url).origin, new URL(page.url()).origin);
    designs.add(url);
  }
  assert.equal(designs.size, 5);
  await appearance();
  const opacity = page.getByRole('slider', { name: '背景不透明度' });
  assert.equal(await opacity.inputValue(), '34');
  await opacity.press('Home');
  await page.reload();
  await page.locator('.chat-input-textarea').waitFor();
  assert.equal(
    await page.locator('.canvas-backdrop').evaluate((el) => getComputedStyle(el).opacity),
    '0',
  );
  await appearance();
  await page.getByRole('slider', { name: '背景不透明度' }).press('End');
  await back();
  assert.equal(
    await page.locator('.canvas-backdrop').evaluate((el) => getComputedStyle(el).opacity),
    '1',
  );
  await appearance();
  await page.getByRole('combobox', { name: '界面主题', exact: true }).selectOption('dark');
  await back();
  assert.equal(
    await page.locator('.canvas-backdrop').evaluate((el) => getComputedStyle(el).opacity),
    '1',
  );
  assert.equal(
    await page.locator('.canvas-backdrop').evaluate((el) => getComputedStyle(el).filter),
    'none',
  );
  const moonlight = await page.locator('.canvas-backdrop').evaluate((el) => getComputedStyle(el).backgroundImage);
  assert.match(moonlight, /waven-moonlight/, 'Dark mode uses its own wave image');
  await page.screenshot({
    path: resolve('.local/sidebar-backdrop-20261203/conversation-dark.png'),
  });
  await appearance();
  await page.getByRole('combobox', { name: '界面主题', exact: true }).selectOption('light');
  await page.getByRole('slider', { name: '背景不透明度' }).scrollIntoViewIfNeeded();
  await page.screenshot({
    path: resolve('.local/sidebar-backdrop-20261203/appearance-opacity.png'),
  });
  await page.locator('.backdrop-setting input[type=file]').setInputFiles({
    name: 'backdrop.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  await page.waitForFunction(() => document.documentElement.dataset.backdrop === 'custom');
  await back();
  assert.match(
    await page.locator('.canvas-backdrop').evaluate((el) => getComputedStyle(el).backgroundImage),
    /data:image/,
  );
  await appearance();
  await page.getByRole('radio', { name: '纯净白瓷' }).focus();
  await page.keyboard.press('Space');
  await back();
  assert.equal(
    await page.locator('.canvas-backdrop').evaluate((el) => getComputedStyle(el).opacity),
    '0',
  );
  await page.getByRole('button', { name: '当前会话资源', exact: true }).click();
  await page.getByRole('button', { name: '项目文件', exact: true }).click();
  await page.locator('.page-workspace').waitFor();
  await page.getByRole('button', { name: '返回对话' }).click();
  await page.getByRole('button', { name: '当前会话资源', exact: true }).click();
  await page.getByRole('button', { name: '附件与产物' }).click();
  await page.locator('.page-files').waitFor();
  await page.getByRole('button', { name: '返回对话' }).click();
  assert.equal(JSON.stringify(state.settings.provider), settingsBefore);
  assert.equal(calls.includes('send_message'), false);
  assert.deepEqual(errors, []);
  console.log(
    'Sidebar/backdrop: recent and grouped views, search, full conversation backdrop, legacy opacity migration, slider persistence, custom upload, no-backdrop and provider isolation passed.',
  );
} finally {
  await browser.close();
  await service.close();
}
