/** Live source UI served by Vite; all host data and commands below are explicit isolated fixtures. No package build. */
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createServer } from '../apps/desktop/node_modules/vite/dist/node/index.js';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';

const resources = resolve('apps/desktop/resources');
const metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const dev = await createServer({
  root: resolve('apps/desktop'),
  configFile: resolve('apps/desktop/vite.config.ts'),
  server: { port: 0, strictPort: false, open: false },
});
await dev.listen();
const address = dev.httpServer!.address() as { port: number };
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', metadata.executable),
  headless: true,
});
const now = Date.now();
const workspaces = [
  'dlow-pet-agent',
  'dlow-blog',
  'NexusVoice',
  'CLIPproxyAPI',
  'design-system',
  'ai-canvas',
  'research-notes',
  'website',
  'mobile-app',
  'devtools',
  'api-service',
  'components',
  'frontend',
  'playground',
  'notes',
  'experiments',
].map((name, index) => ({
  id: `workspace-${index}`,
  name,
  root: `/fixture/projects/${name}`,
  commands: false,
}));
const state: any = {
  settings: {
    provider: { baseUrl: 'https://example.test/v1', model: 'fixture-model', hasApiKey: false },
    petSize: 160,
    reducedMotion: true,
    language: 'en',
    activeSkin: 'dlow.white-bear',
    capabilities: { office: true, browser: true },
  },
  workspaces,
  sessions: [
    {
      id: 'conversation-0',
      title: '优化页面视觉与布局',
      workspace: workspaces[0],
      messages: [
        {
          id: 'message-0',
          role: 'user',
          text: '把导航收进窄栏，让项目和对话有更多空间。',
          status: 'done',
          createdAt: now,
        },
        {
          id: 'message-1',
          role: 'assistant',
          text: '## 给内容留出空间\n\n将功能入口放到最左侧的图标栏，项目和会话拥有独立的列表区域。\n\n- **功能导航**：竖向排列，悬停显示名称。\n- **项目会话**：保留清晰的层级，轻量的选中状态。\n- **阅读区域**：直接呈现正文，减少重复的身份标识。\n\n保持熟悉的操作，让界面安静下来。',
          status: 'done',
          createdAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    },
    ...['调整应用图标为白底', '梳理工作空间与文件', '设计一个更轻盈的开始'].map((title, index) => ({
      id: `conversation-${index + 1}`,
      title,
      workspace: workspaces[0],
      messages: [],
      createdAt: now,
      updatedAt: now,
    })),
    {
      id: 'general',
      title: 'A place for a new idea',
      workspace: null,
      messages: [],
      createdAt: now,
      updatedAt: now,
    },
  ],
  archivedSessions: [],
  activeSessionId: 'conversation-0',
  reminders: [
    {
      id: 'reminder',
      title: 'Fixture reminder',
      status: 'pending',
      dueAt: now + 3600000,
      revision: 1,
      createdAt: now,
    },
  ],
  runtime: { state: 'stopped' },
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
const calls: Array<{ method: string; args: any }> = [];
const errors: string[] = [];
const attachmentData = new Map<string, string>();
let corruptPreview = false;
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 960 },
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/**', async (route) => {
    if (route.request().url().endsWith('/api/events')) {
      await route.fulfill({
        contentType: 'text/event-stream',
        body: 'retry: 600000\nevent: resync\ndata: {}\n\n',
      });
      return;
    }
    if (!route.request().url().endsWith('/api/invoke')) {
      await route.fulfill({ json: {} });
      return;
    }
    const { method, args } = route.request().postDataJSON();
    calls.push({ method, args });
    let result: any;
    if (method === 'get_snapshot') result = state;
    else if (method === 'get_transcript') result = [];
    else if (method === 'upload_asset') {
      result = {
        id: `asset-${state.assets.length}`,
        sessionId: args.sessionId,
        kind: 'attachment',
        name: args.name,
        extension: args.name.split('.').at(-1),
        size: Buffer.from(args.dataBase64, 'base64').length,
        createdAt: now,
      };
      state.assets.push(result);
      attachmentData.set(result.id, args.dataBase64);
    } else if (method === 'preview_asset') {
      const asset = state.assets.find((item: any) => item.id === args.id);
      result =
        asset.extension === 'png'
          ? {
              type: 'image',
              src: `data:image/png;base64,${corruptPreview ? 'broken' : attachmentData.get(args.id)}`,
              blocks: [],
              nextCursor: null,
            }
          : { type: 'txt', blocks: [{ text: 'Fixture document preview.' }], nextCursor: null };
    } else if (method === 'export_asset') {
      /* Record the host request; the fixture does not write a file. */
    } else if (method === 'workspace_action' && args.action === 'workspace_files') result = [];
    else if (method === 'workspace_action' && args.action === 'workspace_git')
      result = { available: false, files: [] };
    else if (method === 'select_session') state.activeSessionId = args.id;
    else if (method === 'create_session') {
      result = `created-${state.sessions.length}`;
      state.sessions.push({
        id: result,
        title: '',
        workspace: workspaces.find((item) => item.id === args.workspaceId) ?? null,
        messages: [],
        createdAt: now,
        updatedAt: now,
      });
      state.activeSessionId = result;
    } else if (method === 'set_session_archived') {
      const session = state.sessions.find((item: any) => item.id === args.id);
      if (args.archived) {
        state.sessions = state.sessions.filter((item: any) => item.id !== args.id);
        state.archivedSessions.push({
          ...session,
          workspaceName: session.workspace?.name,
          archivedAt: now,
        });
      } else {
        const archived = state.archivedSessions.find((item: any) => item.id === args.id);
        state.archivedSessions = state.archivedSessions.filter((item: any) => item.id !== args.id);
        state.sessions.push(archived);
        state.activeSessionId = args.id;
      }
    } else if (method !== 'lease') throw new Error(`Unexpected fixture command: ${method}`);
    await route.fulfill({ json: { result } });
  });
  const url = `http://127.0.0.1:${address.port}/w/${'0'.repeat(32)}/index.html`;
  await page.goto(url);
  await page.getByRole('button',{name:'Group conversations by workspace'}).click();
  await page.locator('.message-assistant .desktop-chat-markdown').waitFor();
  assert.equal(
    await page
      .locator('.message-assistant .message-avatar, .message-assistant .message-author')
      .count(),
    0,
  );
  const rail = page.locator('.sidebar');
  const projects = page.locator('.project-groups');
  const geometry = await page.evaluate(() => {
    const box = (selector: string) =>
      document.querySelector(selector)!.getBoundingClientRect().toJSON();
    return {
      sidebar: box('.sidebar'),
      pane: box('.session-pane'),
      groups: box('.project-groups'),
    };
  });
  console.log('Sidebar geometry:', JSON.stringify(geometry));
  await mkdir(resolve('.local/screenshots'), { recursive: true });
  await page.screenshot({ path: resolve('.local/screenshots/sidebar-rail-initial.png') });
  assert.equal(geometry.sidebar.width, 264);
  assert.ok(geometry.pane.x >= geometry.sidebar.x);
  assert.ok(
    geometry.groups.y < 290,
    'Search and navigation should leave projects near the top',
  );
  assert.ok(geometry.groups.height > geometry.sidebar.height * 0.6, 'Conversations retain most of the sidebar below the window toolbar');
  assert.equal(await rail.locator('.rail-primary .rail-button').count(), 2);
  await page.getByRole('button',{name:'More tools'}).click();
  const home = page.getByRole('button', { name: 'Overview', exact: true });
  await home.click();
  await page.locator('.page-overview').waitFor();
  await rail.getByRole('button', { name: 'Conversations', exact: true }).click();
  const group = page.locator('[data-workspace-id="workspace-0"]');
  const disclosure = group.getByRole('button', { name: /dlow-pet-agent/ }).first();
  await disclosure.click();
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
  assert.equal(await group.locator('.project-conversation').count(), 0);
  await disclosure.click();
  await group.getByRole('button', { name: '调整应用图标为白底', exact: true }).click();
  // Wait for the async host selection to reach the UI before checking fixture state.
  const selectedConversation = group.locator('[aria-current="page"][aria-label="调整应用图标为白底"]');
  await selectedConversation.waitFor();
  assert.equal(state.activeSessionId, 'conversation-1');
  await group.getByRole('button', { name: '优化页面视觉与布局', exact: true }).click();
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await page.getByRole('dialog').getByRole('combobox').click();
  await page.locator('[role="option"]').filter({ hasText: state.workspaces[1].name }).click();
  await page.getByRole('button', { name: 'Create conversation', exact: true }).click();
  assert.equal(
    calls.findLast((call) => call.method === 'create_session')?.args.workspaceId,
    'workspace-1',
  );
  await group.getByRole('button', { name: '优化页面视觉与布局', exact: true }).click();
  await group.getByRole('button', { name: 'Archive 调整应用图标为白底', exact: true }).click();
  await page.getByRole('button', { name: /Archived conversations/ }).click();
  await page.locator('.archive-dialog').waitFor();
  await page.keyboard.press('Control+n');
  await page.keyboard.press('Control+k');
  assert.equal(await page.getByRole('dialog').count(), 1, 'New chat cannot stack over the archive');
  assert.equal(await page.locator('.session-search input').count(), 0, 'Search cannot take focus behind a dialog');
  await page.getByRole('button', { name: 'Restore 调整应用图标为白底', exact: true }).click();
  await selectedConversation.waitFor();
  assert.equal(state.activeSessionId, 'conversation-1');
  await group.getByRole('button', { name: '优化页面视觉与布局', exact: true }).click();

  // A full list scrolls independently, leaving navigation and archive controls in place.
  await page.evaluate(() => {
    document.querySelector('.project-groups')!.scrollTop = 10000;
  });
  assert.ok(await projects.evaluate((element) => element.scrollTop > 0));
  assert.equal(await rail.getByRole('button', { name: 'More tools', exact: true }).isVisible(), true);
  await projects.evaluate((element) => {
    element.scrollTop = 0;
  });
  await mkdir(resolve('.local/screenshots'), { recursive: true });
  await page.mouse.move(1000, 500);
  await page.screenshot({ path: resolve('.local/screenshots/sidebar-rail-light.png') });
  await page.getByRole('button', { name: 'More tools' }).click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('combobox', { name: 'Color theme', exact: true }).selectOption('dark');
  await page.getByRole('button', { name: 'Back to workbench', exact: true }).click();
  await page.mouse.move(1000, 500);
  await page.screenshot({ path: resolve('.local/screenshots/sidebar-rail-dark.png') });

  // Exercise the real paste/FileReader chain against an explicit host upload fixture.
  const png = (await readFile(resolve('.local/screenshots/sidebar-rail-light.png'))).toString(
    'base64',
  );
  const composer = page.locator('.chat-input-textarea');
  const paste = async (name: string) => {
    await composer.evaluate(
      (element, { png, name }) => {
        const clipboardData = new DataTransfer();
        clipboardData.items.add(
          new File([Uint8Array.from(atob(png), (character) => character.charCodeAt(0))], name, {
            type: 'image/png',
          }),
        );
        element.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
        );
      },
      { png, name },
    );
  };
  await paste('layout.png');
  const thumbnail = page.locator('.selected-image-thumbnail').first();
  await thumbnail.waitFor();
  await thumbnail.evaluate((image: HTMLImageElement) => image.decode());
  assert.equal(calls.findLast((call) => call.method === 'upload_asset')?.args.dataBase64, png);
  assert.equal(await page.locator('.desktop-composer .selected-files').count(), 1);
  assert.equal(await page.locator('.image-attachment .attachment-preview').innerText(), '');
  const useImage = page.getByRole('button', { name: 'Use layout.png for local layout only' });
  assert.equal(await useImage.innerText(), 'Use in file');
  assert.equal(await useImage.getAttribute('aria-pressed'), 'false');
  await useImage.focus();
  await page.keyboard.press('Space');
  assert.equal(await useImage.getAttribute('aria-pressed'), 'true');
  assert.equal(await useImage.innerText(), 'Layout only');
  assert.match(await page.locator('.attachment-mode-hint').innerText(), /file name, type and ID/);
  await page.screenshot({ path: resolve('.local/screenshots/composer-image-attachment.png') });
  const openImage = page
    .locator('.selected-files')
    .getByRole('button', { name: 'layout.png', exact: true });
  await openImage.click();
  const lightbox = page.getByRole('dialog', { name: 'layout.png', exact: true });
  await lightbox.locator('img').evaluate((image: HTMLImageElement) => image.decode());
  assert.equal(await lightbox.locator('.file-preview-content, h2, .modal-actions').count(), 0);
  assert.equal(
    await lightbox.locator('img').evaluate((image) => getComputedStyle(image).borderWidth),
    '0px',
  );
  await page.screenshot({ path: resolve('.local/screenshots/image-preview-clean.png') });
  await lightbox.getByRole('button', { name: 'Export file', exact: true }).click();
  assert.equal(
    calls.findLast((call) => call.method === 'export_asset')?.args.id,
    state.assets[0].id,
  );
  await lightbox.getByRole('button', { name: 'Close', exact: true }).focus();
  await page.keyboard.press('Tab');
  assert.ok(
    await lightbox
      .getByRole('button', { name: 'Export file', exact: true })
      .evaluate((element) => element === document.activeElement),
  );
  await page.keyboard.press('Escape');
  await lightbox.waitFor({ state: 'hidden' });
  assert.ok(await openImage.evaluate((element) => element === document.activeElement));
  await openImage.click();
  await lightbox.click({ position: { x: 4, y: 200 } });
  await lightbox.waitFor({ state: 'hidden' });
  corruptPreview = true;
  await openImage.click();
  await lightbox.getByRole('alert').waitFor();
  assert.equal(await lightbox.getByRole('alert').innerText(), 'Could not display this image.');
  corruptPreview = false;
  await lightbox.getByRole('button', { name: 'Try again', exact: true }).click();
  await lightbox.locator('img').evaluate((image: HTMLImageElement) => image.decode());
  await page.keyboard.press('Escape');
  await paste('second.png');
  await page
    .locator('.selected-files')
    .getByRole('button', { name: 'second.png', exact: true })
    .waitFor();
  await page
    .locator('.desktop-composer input[type="file"]')
    .setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Fixture document preview.'),
    });
  const documentAttachment = page
    .locator('.selected-files')
    .getByRole('button', { name: 'notes.txt', exact: true });
  await documentAttachment.waitFor();
  await documentAttachment.click();
  await page
    .getByRole('dialog', { name: 'notes.txt', exact: true })
    .getByText('Fixture document preview.', { exact: true })
    .waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.image-attachment').last().hover();
  await page.getByRole('button', { name: 'Remove second.png', exact: true }).click();
  assert.equal(await page.locator('.composer-attachment').count(), 2);
  assert.equal(await openImage.isVisible(), true);
  assert.equal(
    state.assets.length,
    3,
    'Deselecting an attachment does not delete its saved host asset',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await openImage.click();
  await lightbox.locator('img').evaluate((image: HTMLImageElement) => image.decode());
  assert.ok(
    await lightbox
      .locator('img')
      .evaluate((image) => image.getBoundingClientRect().width <= innerWidth),
  );
  await page.screenshot({ path: resolve('.local/screenshots/image-preview-mobile.png') });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 960 });

  state.settings.language = 'zh';
  state.settings.provider.vision = true;
  await page.reload();
  await rail.getByRole('button', { name: '对话', exact: true }).waitFor();
  assert.equal(await page.locator('.new-chat').isVisible(), true);
  await page.screenshot({ path: resolve('.local/screenshots/sidebar-rail-zh.png') });
  await paste('布局参考.png');
  await page.locator('.selected-image-thumbnail').evaluate((image: HTMLImageElement) => image.decode());
  const imageMode = page.getByRole('button', { name: '仅使用 布局参考.png 在本地排版' });
  assert.equal(await imageMode.innerText(), '模型识图');
  await imageMode.click();
  assert.equal(await imageMode.innerText(), '仅排版');
  await paste('一起分析.png');
  await page.getByText('本轮只会将标有「模型识图」的图片发给模型。', { exact: true }).waitFor();
  await page.locator('.image-attachment').last().hover();
  await page.getByRole('button', { name: '移除 一起分析.png', exact: true }).click();
  assert.equal(await imageMode.getAttribute('aria-pressed'), 'true');
  await page.mouse.move(1000, 500);
  await page.screenshot({ path: resolve('.local/screenshots/appearance-combined-zh.png') });
  await page.locator('.image-attachment').hover();
  assert.equal(await page.getByRole('button', { name: '移除 布局参考.png', exact: true }).isVisible(), true);
  for (const viewport of [
    { width: 900, height: 720 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const mobile = viewport.width < 761;
    if (mobile) {
      const toggle = page.locator('.sidebar-mobile-toggle');
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      await page.screenshot({ path: resolve('.local/screenshots/sidebar-rail-mobile.png') });
      const first = rail.getByRole('button').first();
      await first.focus();
      await page.keyboard.press('Shift+Tab');
      assert.ok(
        await page
          .getByRole('button', { name: '更多工具', exact: true })
          .evaluate((element) => element === document.activeElement),
      );
      await page.keyboard.press('Tab');
      assert.ok(await first.evaluate((element) => element === document.activeElement));
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.sidebar').isVisible(), false);
      assert.ok(await toggle.evaluate((element) => element === document.activeElement));
      await toggle.click();
      await page.locator('.new-chat').click();
      await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.equal(await page.locator('.sidebar').isVisible(), true);
      await page.getByRole('button', { name: '更多工具', exact: true }).click();
      await page.getByRole('button', { name: '概览', exact: true }).click();
      assert.equal(await page.locator('.sidebar').isVisible(), false);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.locator('.sidebar-mobile-toggle').click();
  await page.keyboard.press('Control+k');
  await page.waitForFunction(() => document.activeElement?.matches('.session-search input'));
  await page.setViewportSize({ width: 900, height: 420 });
  await page.locator('.session-sidebar-open').waitFor({ state: 'hidden' });
  assert(await page.locator('.session-search input').evaluate(el => el === document.activeElement),
    'Docking the sidebar preserves keyboard focus in search');
  assert.ok(
    await rail
      .getByRole('button', { name: '更多工具', exact: true })
      .evaluate((element) => element.getBoundingClientRect().bottom <= innerHeight),
  );
  assert.equal(await page.locator('.sidebar').isVisible(), true);
  assert.deepEqual(errors, []);
  assert.equal(
    calls.some((call) => call.method === 'send_message'),
    false,
  );
  console.log(
    'Live-source sidebar: layout, navigation, selection, creation, archive/restore, scrolling, themes, translations and mobile keyboard flows passed. Host actions used explicit fixtures; no model requests or package build.',
  );
} finally {
  await browser.close();
  await dev.close();
}
