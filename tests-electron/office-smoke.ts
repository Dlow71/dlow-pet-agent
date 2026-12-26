// Run against a built desktop or pass --packaged /path/to/executable. No account is required.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  chromium,
  _electron as electron,
  type ElectronApplication,
  type Browser,
  type Page,
} from 'playwright-core';
import { checkOfficeWindow } from './window-size';
import { createOffice, readOffice } from '../packages/capabilities/src/office';
import { clearedSmokeEnvironment } from './smoke-updates';

const desktop = resolve('apps/desktop');
const index = process.argv.indexOf('--packaged');
const executable =
  index >= 0
    ? resolve(process.argv[index + 1])
    : createRequire(join(desktop, 'package.json'))('electron');
const profile = mkdtempSync(join(tmpdir(), 'waven-office-test-'));
const child =
  index < 0
    ? undefined
    : spawn(executable, ['--remote-debugging-port=0'], {
        env: clearedSmokeEnvironment(process.env, profile),
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
const closed = child && once(child, 'exit');
// Hold the completion open until the UI has shown a real, read-only preview.
let finish: (() => void) | undefined;
const requests: string[] = [];
const service = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  requests.push(body);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (delta: unknown, finish_reason: string | null = null) =>
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'fixture-model',
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n',
    );
  const answer = {
    summary: 'Test proposal',
    changes: [
      {
        id: 1,
        before: 'Title',
        after: requests.length === 1 ? 'Suggested title' : 'Second suggestion',
        reason: 'For review',
        sources: [1],
      },
    ],
    sources: [1],
  };
  const text = JSON.stringify(answer);
  send({ role: 'assistant', content: text.slice(0, -2) });
  finish = () => {
    send({ content: text.slice(-2) });
    send({}, 'stop');
    res.end('data: [DONE]\n\n');
  };
  if (requests.length > 1) finish();
});
let browser: Browser | undefined;
let desktopApp: ElectronApplication | undefined;
try {
  let page: Page;
  if (!child) {
    desktopApp = await electron.launch({
      executablePath: executable,
      args: [resolve('tests-electron/hidden-office.mjs')],
      env: clearedSmokeEnvironment(process.env, profile),
    });
    page = await desktopApp.firstWindow();
  } else {
    const endpoint = await new Promise<string>((done, fail) => {
      const timeout = setTimeout(() => fail(new Error('Office smoke startup timed out')), 30000);
      child.on('error', fail);
      child.on('exit', () => {
        clearTimeout(timeout);
        fail(new Error('Office smoke host exited'));
      });
      child.stderr.on('data', (chunk) => {
        const url =
          /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/.exec(
            String(chunk),
          );
        if (url) {
          clearTimeout(timeout);
          done(url[1]);
        }
      });
    });
    browser = await chromium.connectOverCDP(endpoint);
    const context = browser.contexts()[0];
    page =
      context.pages().find((p) => p.url().startsWith('dlow://app/')) ??
      context.pages()[0] ??
      (await context.waitForEvent('page'));
  }
  page.setDefaultTimeout(25000);
  await page.waitForURL('dlow://app/**');
  await page.waitForSelector('button');
  const ipc = (name: string, args = {}) =>
    page.evaluate(({ name, args }) => (window as any).dlowDesktop.invoke(name, args), {
      name,
      args,
    });
  const { activeSessionId: sessionId, settings } = await ipc('get_snapshot');
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  const baseUrl = 'http://127.0.0.1:' + (service.address() as any).port + '/v1';
  settings.provider = {
    ...settings.provider,
    baseUrl,
    model: 'fixture-model',
    keyStorage: 'local',
    api: 'openai-completions',
  };
  settings.modelProviders = [
    {
      ...settings.modelProviders[0],
      baseUrl,
      api: 'openai-completions',
      models: [{ id: 'fixture-model' }],
    },
  ];
  const cases = [
    {
      name: 'paper.docx',
      format: 'docx' as const,
      title: 'Title',
      paragraphs: ['Abstract', 'Study visits [1]', 'References', '[1] Sample'],
    },
    {
      name: 'data.xlsx',
      format: 'xlsx' as const,
      title: 'Data',
      sheetName: 'Survey',
      rows: [
        ['Group', 'Visits'],
        ['Pilot', 200],
      ],
    },
    {
      name: 'deck.pptx',
      format: 'pptx' as const,
      title: 'Presentation',
      slides: [{ title: 'Results', bullets: ['Pilot visits'] }],
    },
  ];
  const attachments = [];
  for (const fixture of cases) {
    const bytes = await createOffice(fixture);
    const asset = await ipc('upload_asset', {
      sessionId,
      name: fixture.name,
      dataBase64: Buffer.from(bytes).toString('base64'),
    });
    attachments.push({ ...fixture, bytes, id: asset.id });
  }
  let otherWorkspace: { id: string } | undefined;
  if (desktopApp) {
    const folder = join(profile, 'project');
    mkdirSync(folder);
    const path = join(folder, 'picked.docx');
    writeFileSync(path, attachments[0].bytes);
    await desktopApp.evaluate(
      ({ dialog }, { path, folder }) => {
        dialog.showOpenDialog = (async (options: Electron.OpenDialogOptions) => {
          const directory = options.properties?.includes('openDirectory');
          if (
            !directory &&
            (options.properties?.includes('multiSelections') ||
              options.filters?.[0].extensions.join(',') !== 'docx,xlsx,pptx')
          )
            throw new Error('Office picker did not restrict the selection');
          return { canceled: false, filePaths: [directory ? folder : path] };
        }) as typeof dialog.showOpenDialog;
      },
      { path, folder },
    );
    otherWorkspace = await ipc('choose_workspace');
    await page
      .locator('.welcome-mode-tab')
      .filter({ hasText: /文档|Documents/ })
      .click();
    await page.locator('.welcome-document-actions .primary').click();
    await page.locator('.os-top b').filter({ hasText: 'picked.docx' }).waitFor();
    await page.locator('.os-canvas canvas').first().waitFor({ state: 'attached' });
    const opener = page.locator('.os-top [aria-expanded]');
    if ((await opener.getAttribute('aria-expanded')) === 'false') await opener.click();
    const instruction = page.locator('.os-pane:visible textarea');
    await instruction.fill('Preserve these instructions');
    await page.locator('.os-connect').click();
    await page
      .getByRole('button', { name: /^(Back to workbench|返回工作台)$/ })
      .first()
      .click();
    await page.locator('.os-connect').waitFor();
    assert.equal(await instruction.inputValue(), 'Preserve these instructions');
    await page.locator('.os-top button').first().click();
    await page.locator('.office-studio').waitFor({ state: 'hidden' });
    console.log('Verified Office picker from Documents and offline settings round trip.');
  }
  await ipc('save_settings', { settings, apiKey: randomUUID() });
  await page.locator('.conversation-resources-trigger').click();
  await page
    .locator('.sidebar-tools-list button')
    .filter({ hasText: /附件与产物|Attachments and outputs/ })
    .click();
  for (const file of attachments) {
    const card = page.locator('.file-card').filter({ hasText: file.name });
    await card.locator('button').first().click();
    await page.locator('.os-canvas canvas').first().waitFor({ state: 'attached' });
    if (file.format === 'docx' && desktopApp) await checkOfficeWindow(desktopApp, page);
    const toggle = page.locator('.os-top [aria-expanded]');
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
    const nav = page.locator('.os-rail nav button');
    await nav.nth(1).click();
    const pane = page.locator('.os-pane:visible');
    if (file.format === 'docx') {
      await pane.getByRole('button', { name: /^(Citations|引文关联)$/ }).click();
      await pane.locator('details summary').first().click();
      assert.match(await pane.innerText(), /Study visits/);
      await nav.nth(2).click();
      await pane.locator('textarea').fill('[[Study]]');
      if (otherWorkspace) {
        const reconnect = async () => {
          const pause = page.locator('.os-paused');
          await pause.waitFor();
          assert.equal(await page.locator('.os-top .os-primary').isEnabled(), false);
          assert.equal(await page.locator('.os-layout').evaluate((el) => el.inert), true);
          await pause.locator('button').click();
          await pause.waitFor({ state: 'hidden' });
          assert.equal(await pane.locator('textarea').inputValue(), '[[Study]]');
        };
        await ipc('create_session', { workspaceId: otherWorkspace.id });
        await reconnect();
        assert.equal((await ipc('get_snapshot')).activeSessionId, sessionId);
        const prompts = await desktopApp!.evaluate(({ app, dialog }) => {
          const previous = dialog.showMessageBoxSync;
          const calls: number[] = [];
          dialog.showMessageBoxSync = ((options: Electron.MessageBoxSyncOptions) => {
            calls.push(options.cancelId ?? -1);
            return 0;
          }) as typeof dialog.showMessageBoxSync;
          try {
            app.quit();
            return calls;
          } finally {
            dialog.showMessageBoxSync = previous;
          }
        });
        assert.deepEqual(prompts, [0]);
        assert.equal((await ipc('get_snapshot')).activeSessionId, sessionId);
        assert.equal(await pane.locator('textarea').inputValue(), '[[Study]]');
        console.log('Verified canceling quit prompts once and leaves the host usable.');
        await ipc('select_workspace', { sessionId, workspaceId: otherWorkspace.id });
        await reconnect();
        assert.equal((await ipc('get_snapshot')).sessions[0].workspace ?? null, null);
        console.log('Verified an unsaved note survives project and conversation switches.');
      }
      await pane.getByRole('button', { name: 'Study', exact: true }).click();
      await pane.locator('article').filter({ hasText: 'Study visits' }).waitFor();
      assert.equal(await pane.locator('.os-search input').inputValue(), 'Study');
      await pane.getByRole('button', { name: /^(Save notebook|保存笔记)$/ }).click();
      await pane.getByRole('button', { name: /^(Saved locally|保存在本机)$/ }).waitFor();
      await nav.nth(1).click();
    }
    await pane
      .locator('article')
      .first()
      .getByRole('button', { name: /^(Revise|修改)$/ })
      .click();
    if (file.format === 'docx') {
      await pane.locator('textarea').fill('Polish title');
      await pane.getByRole('button', { name: /^(Get suggestions|获取建议)$/ }).click();
      await pane.locator('ins').filter({ hasText: 'Suggested title' }).waitFor();
      assert.equal(await pane.locator('.os-bottom .os-primary').count(), 0);
      assert(finish);
      finish();
      await pane.getByRole('button', { name: /^(Edit suggestion|编辑建议)$/ }).click();
      await pane.locator('article textarea').fill('My revision');
      await pane.getByRole('button', { name: /^(Keep my wording|采用我的表述)$/ }).click();
      await pane.locator('textarea').fill('Make it concise');
      await pane.getByRole('button', { name: /^(Request another pass|再改一版)$/ }).click();
      await pane.locator('ins').filter({ hasText: 'Second suggestion' }).waitFor();
      assert.ok(requests[1].includes('My revision'));
      assert.ok(!requests[1].includes('[[Study]]'));
      await pane.getByRole('button', { name: /^(Previous review|回到上一版)$/ }).click();
      await pane.locator('ins').filter({ hasText: 'My revision' }).waitFor();
      await pane.getByRole('button', { name: /^(Discard|丢弃|放弃)$/ }).click();
      const unchanged = await ipc('office_action', {
        sessionId,
        action: 'open',
        source: { assetId: file.id },
      });
      assert.equal(unchanged.versions.length, 0);
      console.log(
        'Verified loopback streaming, custom wording, refinement, previous review and discard.',
      );
    }
    await pane.getByRole('button', { name: /^(Manual revision|手动修改)$/ }).click();
    const replacement = 'Edited ' + file.format;
    await pane.locator('textarea').fill(replacement);
    await pane.locator('.os-primary').click();
    await pane.locator('.os-bottom .os-primary').click();
    await page
      .locator('.os-message')
      .filter({ hasText: /回读核验并应用|Verified and applied/ })
      .waitFor();
    const saved = await page.evaluate(
      async ({ sessionId, assetId }) => {
        const command = (action: string, params = {}) =>
          (window as any).dlowDesktop.invoke('office_action', {
            action,
            sessionId,
            source: { assetId },
            ...params,
          });
        const original = await command('open');
        const edited = await command('history', { version: original.versions[0].id });
        return {
          original: Array.from(original.bytes as Uint8Array),
          edited: Array.from(edited as Uint8Array),
        };
      },
      { sessionId, assetId: file.id },
    );
    assert.deepEqual(Buffer.from(saved.original), Buffer.from(file.bytes));
    assert.ok(
      JSON.stringify((await readOffice(Buffer.from(saved.edited))).blocks).includes(replacement),
    );
    await page.locator('.os-top button').first().click();
    await page.locator('.office-studio').waitFor({ state: 'hidden' });
    console.log(
      'Verified ' + file.format + ' canvas, revision, saved version and unchanged attachment.',
    );
  }
} finally {
  service.closeAllConnections();
  service.close();
  await browser?.close().catch(() => {});
  if (desktopApp) {
    await desktopApp.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await desktopApp.close().catch(() => {});
  }
  if (child && closed) {
    if (child.exitCode === null) child.kill();
    const timeout = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 5000);
    await closed.catch(() => {});
    clearTimeout(timeout);
  }
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
