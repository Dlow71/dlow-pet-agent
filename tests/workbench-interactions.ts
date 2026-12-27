/** Run with the bundled Node after building. Timings are diagnostic, never pass/fail thresholds.
 * Pass an optional dist directory to repeat against a previous build on the same machine.
 * --check runs deterministic interaction assertions in the UI test suite.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { WorkbenchServer } from './helpers/ui-server.ts';
import { openMoreTools, openSettings } from './helpers/navigation.ts';

const check = process.argv[2] === '--check';
const now = Date.now();
const messages = Array.from({ length: 120 }, (_, index) => ({
  id: String(index),
  createdAt: now + index,
  role: index % 2 ? 'assistant' : 'user',
  status: check && index === 119 ? 'streaming' : 'committed',
  text:
    index % 2
      ? '## Review ' +
        index +
        '\n\nConsider the **next step**.\n\n- Check the draft\n- Review `notes.md`'
      : 'Review the project notes for this week.',
}));
const state = {
  settings: {
    language: 'en',
    accessMode: 'full',
    reducedMotion: true,
    activeSkin: 'dlow.white-bear',
    capabilities: { local: false, office: true, browser: true },
    provider: { baseUrl: 'https://example.test/v1', model: 'fixture', hasApiKey: false },
  },
  activeSessionId: 'thread',
  sessions: [{ id: 'thread', title: 'Notes', messages, createdAt: now, updatedAt: now }],
  workspaces: [],
  archivedSessions: [],
  reminders: [],
  approvals: [],
  skills: [],
  assets: [],
  run: null,
  runtime: { state: 'stopped' },
  account: { status: 'signed_out', baseUrl: 'https://example.test', subscriptions: [] },
};
const server = new WorkbenchServer(
  resolve(check ? 'apps/desktop/dist' : (process.argv[2] ?? 'apps/desktop/dist')),
  async (method, args) => {
    if (method === 'mcp_config') {
      if (args.action === 'import') throw new Error('Invalid configuration');
      return [];
    }
    if (method === 'mcp_status') return { servers: [], diagnostics: '' };
    if (method === 'get_snapshot') return state;
    if (method === 'get_transcript') return [];
    if (method === 'lease') return {};
    throw new Error('Unexpected command ' + method);
  },
);
const resources = resolve('apps/desktop/resources');
const { executable } = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: join(resources, 'browser-runtime', executable),
});
try {
  const page = await browser.newPage({
    viewport: { width: 1180, height: 800 },
    reducedMotion: 'reduce',
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(await server.open());
  await page.locator('.message').last().waitFor();
  await page.locator('.chat-input-textarea').fill('Unsaved note');
  await page.evaluate(() => document.fonts.ready);
  if (check) {
    page.setDefaultTimeout(5000);
    const list = page.locator('.message-list');
    const jump = page.locator('.jump-to-latest');
    await page.waitForFunction(() => document.querySelector('.message-list')!.scrollTop > 0);
    await list.evaluate((el) => {
      el.scrollTop = 0;
    });
    await jump.waitFor();
    server.broadcast('domain', {
      type: 'message.delta',
      sessionId: 'thread',
      payload: { messageId: '119', delta: '\n\nStill streaming' },
    });
    const latest = page.locator('.message-assistant').last();
    await latest.getByText('Still streaming').waitFor();
    state.sessions[0].title = 'Refreshed notes';
    server.broadcast('host-changed', {});
    await page.locator('.toolbar-title').filter({ hasText: 'Refreshed notes' }).waitFor();
    assert.match(await latest.innerText(), /Still streaming/);
    const offset = messages[119].text.length;
    // A delayed IPC delta can describe text already received via a snapshot.
    for (const delta of ['\n\nStill streaming', '\n\nStill streaming after refresh']) {
      server.broadcast('domain', { type: 'message.delta', sessionId: 'thread',
        payload: { messageId: '119', delta, offset } });
    }
    await latest.getByText('Still streaming after refresh').waitFor();
    assert.equal((await latest.innerText()).match(/Still streaming/g)?.length, 1);
    assert.equal(await list.evaluate((el) => el.scrollTop), 0);
    await jump.click();
    assert.ok(await list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 2));
    const trigger = page.locator('.access-mode-trigger');
    await trigger.press('Enter');
    await page.locator('[role=menuitemradio][aria-checked=true]:focus').waitFor();
    const menu = (await page.locator('.access-mode-menu').boundingBox())!;
    const anchor = (await trigger.boundingBox())!;
    assert.ok(menu.y + menu.height < anchor.y && menu.x >= anchor.x - 2);
    await page.keyboard.press('Home');
    await page.locator('[role=menuitemradio][aria-checked=false]:focus').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.access-mode-trigger:focus').waitFor();
    await openSettings(page);
    await page.keyboard.press('Control+k');
    await page.keyboard.press('Control+n');
    assert.equal(await page.locator('.new-session-dialog, .session-search').count(), 0);
    assert.equal(await page.locator('.model-management').count(), 0);
    const category = (name: string) =>
      page.locator('.settings-navigation').getByRole('button', { name, exact: true });
    await category('MCP services').click();
    await page.getByRole('button', { name: 'Import MCP JSON' }).click();
    const editor = page.locator('.mcp-edit textarea');
    await editor.fill('{"unfinished":true}');
    await page.locator('.mcp-edit').getByRole('button', { name: 'Import', exact: true }).click();
    await page.locator('.error-toast').waitFor();
    assert.equal(await editor.inputValue(), '{"unfinished":true}');
    await page.setViewportSize({ width: 390, height: 844 });
    const toggle = page.getByRole('button', { name: 'Open settings categories' });
    await toggle.click();
    await page.locator('.settings-menu-close:focus').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.ok(await toggle.evaluate((el) => el === document.activeElement));
    // Expanding an open drawer hides both mobile buttons. Leave the keyboard
    // on a visible category or in the active search field, preserving edits.
    await page.keyboard.press('Enter');
    await page.locator('.settings-menu-close:focus').waitFor();
    await page.setViewportSize({ width: 880, height: 600 });
    await page.locator('.settings-category[aria-current=page]:focus').waitFor({ timeout: 4000 });
    await page.locator('.settings-main:not([inert])').waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await toggle.click();
    const search = page.getByRole('searchbox', { name: 'Search settings' });
    await search.fill('MCP');
    await page.setViewportSize({ width: 1180, height: 800 });
    await page.locator('.settings-main:not([inert])').waitFor();
    assert.equal(await search.inputValue(), 'MCP');
    assert.ok(await search.evaluate((el) => el === document.activeElement));
    assert.equal(await editor.inputValue(), '{"unfinished":true}');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Back to workbench' }).click();
    await trigger.click();
    await page.locator('[role=menuitemradio][aria-checked=true]:focus').waitFor();
    const narrowMenu = (await page.locator('.access-mode-menu').boundingBox())!;
    assert.ok(narrowMenu.x >= 0 && narrowMenu.x + narrowMenu.width <= 390);
    assert.ok(narrowMenu.y >= 0 && narrowMenu.y + narrowMenu.height <= 844);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.chat-input-textarea').inputValue(), 'Unsaved note');
  } else {
    const measure = async (selector: string, ready: string) =>
      page.evaluate(
        ({ selector, ready }) =>
          new Promise<number>((resolve, reject) => {
            const target = document.querySelector<HTMLElement>(selector)!;
            const timeout = setTimeout(() => {
              observer.disconnect();
              reject(new Error(ready));
            }, 4000);
            const observer = new MutationObserver(() => {
              const result = document.querySelector<HTMLElement>(ready);
              if (
                !result ||
                getComputedStyle(result).visibility !== 'visible' ||
                !result.offsetHeight
              )
                return;
              observer.disconnect();
              clearTimeout(timeout);
              resolve(performance.now() - start);
            });
            observer.observe(document.body, { attributes: true, childList: true, subtree: true });
            const start = performance.now();
            target.click();
          }),
        { selector, ready },
      );
    const times = { sidebar: [] as number[], settings: [] as number[], access: [] as number[] };
    for (let i = 0; i < 12; i++) {
      times.sidebar.push(
        await measure('.sidebar-mobile-toggle', '.sidebar-collapsed .chat-layout'),
      );
      await page.locator('.sidebar-mobile-toggle').click();
      await openMoreTools(page);
      const settings = page
        .locator('.sidebar-tools-list')
        .getByRole('button', { name: 'Settings', exact: true });
      await settings.evaluate((el) => el.setAttribute('data-measure', 'settings'));
      times.settings.push(
        await measure('[data-measure=settings]', '.settings-main .general-settings'),
      );
      await page.locator('.settings-return').click();
      times.access.push(
        await measure('.access-mode-trigger', '.floating-panel[data-state=open] .access-mode-menu'),
      );
      await page.waitForFunction(
        () => document.activeElement?.getAttribute('role') === 'menuitemradio',
      );
      await page.keyboard.press('Escape');
      await page.locator('.access-mode-menu').waitFor({ state: 'detached' });
      assert.equal(await page.locator('.chat-input-textarea').inputValue(), 'Unsaved note');
      assert.equal(await page.locator('.message').count(), 120);
    }
    for (const [name, values] of Object.entries(times)) {
      const sorted = values.slice(2).sort((a, b) => a - b);
      console.log(name, {
        medianMs: ((sorted[4] + sorted[5]) / 2).toFixed(2),
        samplesMs: sorted.map((x) => +x.toFixed(2)),
      });
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}
