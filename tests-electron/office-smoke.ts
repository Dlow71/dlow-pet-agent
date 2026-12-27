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
import { checkFeedback } from './feedback-smoke';
import { selectVoice, checkDesign, checkThesisNavigation } from './office-design-smoke';
import { checkOfficeWindow, checkSlideWindow } from './window-size';
import { reviewedWord, marked, replacement } from '../packages/capabilities/test/review-documents';
import {
  createOffice,
  readOffice,
  readFeedback,
  readOfficeArchive,
} from '../packages/capabilities/src/office';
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
let exchange:
  { completion: string; actions: { name: string; args: Record<string, unknown> }[] } | undefined;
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
  if (exchange) {
    const action = exchange.actions.shift();
    if (action) {
      send({
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'tool-' + requests.length,
            type: 'function',
            function: { name: action.name, arguments: JSON.stringify(action.args) },
          },
        ],
      });
      send({}, 'tool_calls');
    } else {
      send({ role: 'assistant', content: exchange.completion });
      send({}, 'stop');
    }
    res.end('data: [DONE]\n\n');
    return;
  }
  const answer = body.includes('data:image/jpeg;base64,')
    ? {
        summary: 'Visual review fixture',
        changes: [],
        sources: [1],
      }
    : {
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
let nativeChild: ReturnType<ElectronApplication['process']> | undefined;
try {
  let page: Page;
  if (!child) {
    desktopApp = await electron.launch({
      executablePath: executable,
      args: [resolve('tests-electron/hidden-office.mjs')],
      env: clearedSmokeEnvironment(process.env, profile),
    });
    nativeChild = desktopApp.process();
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
    vision: true,
    keyStorage: 'local',
    api: 'openai-completions',
  };
  settings.modelProviders = [
    {
      ...settings.modelProviders[0],
      baseUrl,
      api: 'openai-completions',
      models: [{ id: 'fixture-model', vision: true }],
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
      slides: [
        {
          title: 'Results',
          bullets: ['Pilot visits'],
          notes: 'See survey A3. Count visits separately.',
          chart: {
            kind: 'column' as const,
            labels: ['A', 'B'],
            series: [{ name: 'Visits', values: [150, 200] }],
          },
        },
        ...Array.from({ length: 11 }, (_, i) => ({
          title: 'Appendix ' + (i + 1),
          bullets: ['Supplementary material'],
        })),
      ],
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
              options.filters?.[0].extensions.join(',') !== 'docx,xlsx,pptx,pdf')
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
    if (file.format === 'pptx' && desktopApp) await checkSlideWindow(desktopApp, page);
    const toggle = page.locator('.os-top [aria-expanded]');
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
    const nav = page.locator('.os-rail nav button');
    await nav.nth(1).click();
    const pane = page.locator('.os-pane:visible');
    if (file.format === 'pptx') {
      await nav.nth(2).click();
      const source = pane.locator('.os-source-row').filter({ hasText: 'data.xlsx' });
      await source.locator('[aria-pressed=true]').waitFor();
      assert(await source.locator('input').isChecked());
      const notebook = await pane.locator('textarea').inputValue();
      assert(notebook.startsWith('[[Study]]\nA second window\n'));
      assert(notebook.includes('data.xlsx') && notebook.endsWith('Pilot'));
      assert.equal(await pane.locator('article').count(), 0);
      await source.locator('button').click();
      await source.locator('[aria-pressed=false]').waitFor();
      await nav.nth(1).click();
      console.log(
        'Verified pinned evidence across documents and clearing stale results on deselection.',
      );
      assert(!(await pane.innerText()).includes('survey A3'));
      await pane.getByRole('button', { name: /^(Speaker notes|演讲者备注)$/ }).click();
      const note = pane.locator('article').filter({ hasText: 'survey A3' });
      await note.locator('.os-link').click();
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
      assert.equal(await note.getByRole('button', { name: /^(Revise|修改)$/ }).count(), 0);
      await note.getByRole('button', { name: /^(Reference|参考)$/ }).click();
      await pane.getByRole('button', { name: /^(All|全部)$/ }).click();
      console.log('Verified separate speaker notes, slide navigation and selective references.');
    }
    if (file.format === 'docx') {
      const layout = page.locator('.os-read-text:enabled');
      const originalLayout = await layout.elementHandle();
      await layout.click();
      const reader = page.locator('.os-reader');
      await reader.waitFor();
      await reader.getByRole('button', { name: /^(Larger text|增大阅读字号)$/ }).click();
      assert.equal(await reader.locator('output').innerText(), '19px');
      await reader.locator('.os-reading').evaluate((area) => {
        const line = (text: string) =>
          Array.from(area.querySelectorAll('[data-text-index]')).find((el) =>
            el.textContent?.startsWith(text),
          )!.firstChild!;
        const selection = window.getSelection()!;
        selection.setBaseAndExtent(line('Study visits'), 5, line('Abstract'), 3);
        area.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      });
      assert.deepEqual(
        await reader.evaluate(() =>
          Array.from(CSS.highlights.get('office-reader-selection') ?? [], (range) =>
            range.toString(),
          ),
        ),
        ['tract', 'Study'],
      );
      await reader.locator('.os-reader-edit').click();
      assert.equal(
        await reader.evaluate(() => CSS.highlights.has('office-reader-selection')),
        false,
      );
      const ranges = pane.locator('.os-scope article');
      await ranges.nth(1).waitFor();
      assert.deepEqual(await ranges.locator('p').allTextContents(), ['tract', 'Study']);
      const replaceRange = async (accept: boolean) => {
        if (
          (await toggle.getAttribute('aria-expanded')) === 'true' &&
          (await page.evaluate(() => innerWidth < 900))
        )
          await toggle.click();
        await reader
          .locator('.os-reader-body p')
          .filter({ hasText: 'Abstract' })
          .locator('.os-read-number')
          .click();
        await reader.getByRole('button', { name: /^(Reference|参考)$/ }).click();
        const conflict = pane.locator('.os-scope-choice');
        await conflict.waitFor();
        assert.deepEqual(await conflict.locator('mark').allTextContents(), ['tract', 'Abstract']);
        assert.equal(await pane.locator('textarea').count(), 0);
        await conflict
          .getByRole('button', {
            name: accept ? /^(Use new selection|使用本次选择)$/ : /^(Keep current|保留原选区)$/,
          })
          .click();
        await ranges.first().waitFor();
      };
      await replaceRange(false);
      assert.deepEqual(await ranges.locator('p').allTextContents(), ['tract', 'Study']);
      await replaceRange(true);
      assert.deepEqual(await ranges.locator('p').allTextContents(), ['Abstract', 'Study']);
      assert.equal(
        await ranges
          .first()
          .getByRole('button', { name: /^(Manual revision|手动修改)$/ })
          .count(),
        0,
      );
      assert.equal(
        await ranges
          .last()
          .getByRole('button', { name: /^(Manual revision|手动修改)$/ })
          .count(),
        1,
      );
      for (let i = 0; i < 2; i++)
        await ranges
          .first()
          .getByRole('button', { name: /^(Remove|移除)$/ })
          .click();
      if (
        (await toggle.getAttribute('aria-expanded')) === 'true' &&
        (await page.evaluate(() => innerWidth < 900))
      )
        await toggle.click();
      await reader.locator('.os-reading').evaluate((area) => {
        const lines = Array.from(area.querySelectorAll('[data-text-index]'));
        const last = lines.at(-1)!.firstChild!;
        window
          .getSelection()!
          .setBaseAndExtent(lines[0].firstChild!, 0, last, last.textContent!.length);
        area.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      });
      await reader.locator('.os-reader-edit').click();
      const pages = pane.locator('.os-scope-pages');
      await pages.waitFor();
      assert.equal(await ranges.count(), 4);
      await pages.locator('button').last().click();
      assert.deepEqual(await ranges.locator('p').allTextContents(), ['[1] Sample']);
      await ranges.getByRole('button', { name: /^(Manual revision|手动修改)$/ }).click();
      assert.equal(await pane.locator('textarea').inputValue(), '[1] Sample');
      await pane.getByRole('button', { name: /^(Cancel|取消)$/ }).click();
      await pages.waitFor();
      assert.equal(await pages.locator('small').innerText(), '2 / 2');
      await ranges.getByRole('button', { name: /^(Remove|移除)$/ }).click();
      assert.equal(await pages.count(), 0);
      assert.deepEqual(await ranges.locator('p').allTextContents(), [
        'Title',
        'Abstract',
        'Study visits [1]',
        'References',
      ]);
      await pane.locator('.os-to-instructions').click();
      assert(await pane.locator('textarea').evaluate((input) => document.activeElement === input));
      for (let i = 0; i < 4; i++)
        await ranges
          .first()
          .getByRole('button', { name: /^(Remove|移除)$/ })
          .click();
      if (
        (await toggle.getAttribute('aria-expanded')) === 'true' &&
        (await page.evaluate(() => innerWidth < 900))
      )
        await toggle.click();
      await reader.locator('.os-reader-bar button').first().click();
      await reader.waitFor({ state: 'detached' });
      assert(await originalLayout?.evaluate((el) => el.isConnected));
      assert.equal(await page.locator('.os-editor-layer[inert]').count(), 0);
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
      await nav.nth(1).click();
      console.log(
        'Verified reverse multi-paragraph selection, both conflict choices, read-only reference and return to the same Word editor.',
      );
      await pane.getByRole('button', { name: /^(Citations|引文关联)$/ }).click();
      await pane.locator('.os-search input').fill('Study visits');
      await pane.locator('article').first().waitFor();
      assert.doesNotMatch(await pane.innerText(), /No matches|没有匹配项/);
      await pane.locator('details summary').first().click();
      await pane.locator('details[open] p').filter({ hasText: 'Study visits' }).first().waitFor();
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
      const source = pane.locator('.os-source-row').filter({ hasText: 'data.xlsx' });
      await source.locator('button').click();
      await source.locator('[aria-pressed=true]').waitFor();
      assert(await source.locator('input').isChecked());
      await pane.locator('.os-search input').fill('Pilot');
      await pane.locator('.os-search button').click();
      const match = pane.locator('article').filter({ hasText: 'Pilot' });
      await match.first().waitFor();
      const notebook = pane.locator('textarea');
      await match
        .first()
        .getByRole('button', { name: /^(Clip to notebook|摘录到笔记)$/ })
        .click();
      await match
        .first()
        .getByRole('button', { name: /^(Locate excerpt|定位已摘录内容)$/ })
        .click();
      const clipping = await notebook.evaluate((el: HTMLTextAreaElement) =>
        el.value.slice(el.selectionStart, el.selectionEnd),
      );
      assert(clipping.includes('data.xlsx') && clipping.endsWith('Pilot'));
      const note = () => ipc('office_action', { sessionId, action: 'note' });
      const earlier = await note();
      const other = earlier.note + '\nA second window';
      await ipc('office_action', {
        sessionId,
        action: 'save_note',
        revision: earlier.revision,
        note: other,
      });
      await notebook.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
      await pane.locator('.os-note-conflict').waitFor();
      assert.equal((await note()).note, other);
      assert((await notebook.inputValue()).includes(clipping));
      await pane.getByRole('button', { name: /^(Combine in draft|合并到草稿)$/ }).click();
      assert.equal(await notebook.inputValue(), other + '\n\n' + clipping);
      assert.equal((await note()).note, other);
      await pane.getByRole('button', { name: /^(Save notebook|保存笔记)$/ }).click();
      await pane.getByRole('button', { name: /^(Saved locally|保存在本机)$/ }).waitFor();
      assert.equal((await note()).note, other + '\n\n' + clipping);
      console.log(
        'Verified a concurrent notebook save, non-destructive merge, selected clipping and explicit save.',
      );
      await source.locator('input').uncheck();
      await match.first().waitFor({ state: 'detached' });
      await nav.nth(1).click();
    }
    await pane
      .locator('article')
      .first()
      .getByRole('button', { name: /^(Revise|修改)$/ })
      .click();
    if (file.format === 'docx') {
      await selectVoice(page);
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
      for (const req of requests.slice(0, 2)) {
        const content = JSON.parse(req).messages.at(-1).content;
        const review = JSON.parse(typeof content === 'string' ? content : content[0].text);
        assert.equal(review.styleSample, 2);
        assert.equal(review.passages[1].editable, false);
      }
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
      await checkDesign(page, desktopApp);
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
  await checkThesisNavigation(page, sessionId, ipc);
  const pdf = await checkFeedback(page, sessionId, ipc, requests, desktopApp);
  exchange = {
    completion: 'End of feedback chat protocol test.',
    actions: [{ name: 'read_feedback', args: { assetId: pdf.id } }],
  };
  const count = requests.length;
  if (!(await page.locator('.sidebar').isVisible()))
    await page.locator('.sidebar-mobile-toggle').click();
  await page.locator('.rail-primary .rail-button').first().click();
  const question = 'Show me the PDF comments.';
  await ipc('send_message', {
    sessionId,
    requestId: randomUUID(),
    message: question,
    attachmentIds: [pdf.id],
  });
  await page
    .locator('.message-assistant')
    .filter({ hasText: 'End of feedback chat protocol test.' })
    .waitFor();
  assert.equal(requests.length, count + 2);
  assert(requests[count].includes(pdf.id));
  assert(!requests[count].includes('Hidden note'));
  const questionRow = page.locator('.message-user').filter({ hasText: question }).last();
  assert.equal(await questionRow.locator('.message-text').innerText(), question);
  assert.equal(await questionRow.locator('.message-file bdi').innerText(), pdf.name);
  await questionRow.locator('.message-file button').last().click();
  await page.locator('.composer-attachment').waitFor();
  await questionRow.locator('.message-file button').last().click();
  assert.equal(await page.locator('.composer-attachment').count(), 1);
  await page.locator('.attachment-remove').click();
  const group = page.locator('.tool-group').last();
  await page.locator('.tool-review-shortcut').last().click();
  await page.locator('.os-pdf-sheet canvas').waitFor();
  await page.locator('.os-top button').first().click();
  await page.locator('.office-studio').waitFor({ state: 'hidden' });
  await group.locator(':scope > summary').click();
  await group.locator('.tool-step > summary').first().click();
  const marks = group.locator('.tool-document-marks button');
  assert.equal(await marks.count(), 5);
  await marks.filter({ hasText: 'Revise methods.' }).click();
  await page.locator('.os-mark[data-chosen=true]').filter({ hasText: 'Revise methods.' }).waitFor();
  await page.locator('.os-top button').first().click();
  await page.locator('.office-studio').waitFor({ state: 'hidden' });
  assert.equal(requests.length, count + 2);
  console.log(
    'Verified real Pi feedback receipt, clean message and file reference, reattachment and direct PDF mark navigation.',
  );
  const wordId = attachments[0].id;
  exchange = {
    completion: 'End of copy protocol test.',
    actions: [
      { name: 'read_file', args: { assetId: wordId, checks: true } },
      { name: 'read_file', args: { assetId: wordId } },
      {
        name: 'edit_office',
        args: {
          assetId: wordId,
          outputName: 'reviewed-copy.docx',
          replacements: [
            { find: 'Title', replace: 'Pilot results' },
            { find: 'Study visits', replace: 'Monthly visits' },
          ],
        },
      },
    ],
  };
  await ipc('send_message', {
    sessionId,
    requestId: randomUUID(),
    message: 'Revise title and visit wording in a copy.',
    attachmentIds: [wordId],
  });
  await page
    .locator('.message-assistant')
    .filter({ hasText: 'End of copy protocol test.' })
    .waitFor();
  await page
    .locator('.tool-review-shortcut')
    .filter({ hasText: /查看交稿检查|Open checks/ })
    .last()
    .click();
  await page.locator('.os-submission').waitFor();
  await page.locator('.os-top button').first().click();
  await page.locator('.office-studio').waitFor({ state: 'hidden' });
  const copyCard = page.locator('.file-card').filter({ hasText: 'reviewed-copy.docx' });
  await copyCard.locator('button').first().click();
  const toggle = page.locator('.os-top [aria-expanded]');
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  const compare = page.getByRole('button', { name: /^(Compare with original|与原件对比)$/ });
  await compare.click();
  const diffs = page.locator('.os-comparison article');
  await diffs.nth(1).waitFor();
  assert.equal(await diffs.count(), 2);
  const title = diffs.filter({ hasText: 'Pilot results' });
  assert.equal(await title.locator('del').innerText(), 'Title');
  const citeTitle = title.locator('.os-change-actions input');
  await citeTitle.check();
  await page.locator('.os-rail nav button').first().click();
  const quoted = page.locator('.os-scope article').filter({ hasText: 'Pilot results' });
  await quoted.waitFor();
  assert.match(await quoted.innerText(), /Reference|参考/);
  assert.match(await quoted.innerText(), /Before change|修改前/);
  assert.match(await quoted.innerText(), /After change|修改后/);
  assert.match(
    await page.locator('.os-pane:visible textarea').inputValue(),
    /Summarize the selected differences|按位置整理修改说明/,
  );
  await quoted.locator('.os-selection-heading button.os-link').click();
  await citeTitle.waitFor();
  assert.equal(await diffs.count(), 1);
  assert(await citeTitle.isChecked());
  await page.getByRole('button', { name: /^(Show all changes|显示全部差异)$/ }).click();
  await diffs.nth(1).waitFor();
  await citeTitle.uncheck();
  await citeTitle.check();
  await title
    .getByRole('button', { name: /^(Preview undo for this change|预览还原这一处)$/ })
    .click();
  const pane = page.locator('.os-pane:visible');
  await pane.locator('ins').filter({ hasText: 'Title' }).waitFor();
  await pane.locator('.os-bottom .os-primary').click();
  await page
    .locator('.os-message')
    .filter({ hasText: /回读核验并应用|Verified and applied/ })
    .waitFor();
  assert.equal(await page.locator('.os-scope article').count(), 0);
  console.log(
    'Verified a read-only version citation, exact navigation and invalidation after editing.',
  );
  await page.locator('.os-rail nav button').last().click();
  const base = page.getByRole('button', { name: /^(Compare with initial file|与初始文件对比)$/ });
  await base.click();
  await diffs.filter({ hasText: 'Pilot results' }).waitFor();
  assert.equal(await diffs.count(), 1);
  await page.locator('.os-comparison > .os-line button').first().click();
  await page
    .getByText(/Matches working copy|与工作副本一致/)
    .first()
    .waitFor();
  await compare.click();
  await diffs.filter({ hasText: 'Monthly' }).waitFor();
  assert.equal(await diffs.count(), 1);
  const created = (await ipc('get_snapshot')).assets.find(
    (a: any) => a.name === 'reviewed-copy.docx',
  );
  assert(created.hasOriginal && created.sessionId === sessionId);
  const openOriginal = await ipc('office_action', {
    sessionId,
    source: { assetId: created.id },
    action: 'origin',
  });
  assert.deepEqual(Buffer.from(openOriginal.bytes), Buffer.from(attachments[0].bytes));
  assert.equal(requests.length, count + 6);
  const checksReply = JSON.parse(requests[count + 3]).messages.at(-1);
  assert.equal(checksReply.role, 'tool');
  assert(JSON.stringify(checksReply.content).includes('missingBookmarks'));
  assert(!JSON.stringify(checksReply.content).includes('Study visits'));
  await page.locator('.os-top button').first().click();
  await page.locator('.office-studio').waitFor({ state: 'hidden' });
  console.log(
    'Verified a real Pi Word copy, on-demand comparison, partial undo and original bytes.',
  );

  // Keep the application, Pi, files and rendering real. Only the provider's
  // response is scripted. Verify the layout handle against the first tool turn.
  const layoutStart = requests.length;
  const inputLayout = await readOffice(attachments[0].bytes, 0, undefined, { layout: true });
  const set = { align: 'both', sizePt: 13, firstLineChars: 2, lineMultiple: 1.5, eastAsia: '宋体' };
  exchange = {
    completion: 'End of format protocol test.',
    actions: [
      { name: 'read_file', args: { assetId: wordId, layout: true, query: 'Study visits' } },
      {
        name: 'edit_office',
        args: {
          assetId: wordId,
          outputName: 'format-copy.docx',
          formatting: {
            layoutId: inputLayout.layoutId,
            groups: [{ paragraphs: [2], set }],
          },
        },
      },
    ],
  };
  await ipc('send_message', {
    sessionId,
    requestId: randomUUID(),
    message: 'Format only the Study visits paragraph. Preserve the original.',
    attachmentIds: [wordId],
  });
  await page.locator('.message-assistant').filter({ hasText: exchange.completion }).waitFor();
  assert.equal(requests.length, layoutStart + 3);
  const layoutReply = JSON.parse(requests[layoutStart + 1]).messages.at(-1);
  assert.equal(layoutReply.role, 'tool');
  assert(JSON.stringify(layoutReply.content).includes(String(inputLayout.layoutId)));
  const formatted = (await ipc('get_snapshot')).assets.find(
    (a: any) => a.name === 'format-copy.docx',
  );
  assert(formatted?.hasOriginal);
  const savedDoc = await ipc('office_action', {
    sessionId,
    source: { assetId: formatted.id },
    action: 'open',
  });
  const reopened = await readOffice(new Uint8Array(savedDoc.bytes), 0, undefined, {
    layout: true,
    query: 'Study visits',
  });
  const block = (reopened.blocks as any[]).find((b) => b.paragraph === 2);
  assert.equal(block.text, 'Study visits [1]');
  for (const [key, value] of Object.entries(set)) assert.equal(block.format[key], value);
  await page
    .locator('.file-card')
    .filter({ hasText: 'format-copy.docx' })
    .locator('button')
    .first()
    .click();
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await compare.click();
  await diffs.locator('.os-format-diff').waitFor();
  assert.equal(await diffs.count(), 1);
  assert.match(await diffs.innerText(), /1\.5×/);
  assert.match(await diffs.innerText(), /13 (磅|pt)/);
  assert.equal(await diffs.locator('del,ins').count(), 0);
  await page.locator('.os-top button').first().click();
  await page.locator('.office-studio').waitFor({ state: 'hidden' });
  console.log(
    'Verified Pi layout read, isolated formatting copy, exact properties and the format-only comparison.',
  );

  // Ask the bundled Pi tools to resolve a marked phrase that also occurs
  // unmarked inside a table. Confirm the tool receipt and reopen the bytes
  // stored by the host independently of the provider's final message.
  const beforeMarks = requests.length;
  const reviewInput = await reviewedWord('table');
  const reviewFile = await ipc('upload_asset', {
    sessionId,
    name: 'supervised.docx',
    dataBase64: Buffer.from(reviewInput).toString('base64'),
  });
  const feedback = await readFeedback(reviewInput, 'docx');
  const reviewId = feedback.reviewId;
  assert(reviewId);
  const assetId = reviewFile.id;
  const answer = 'Distinguished visits from unique readers.';
  exchange = {
    completion: 'End of marked text protocol test.',
    actions: [
      { name: 'read_feedback', args: { assetId } },
      {
        name: 'edit_office',
        args: {
          assetId,
          reviewId,
          outputName: 'targeted-phrase.docx',
          replacements: [{ commentId: 'c-7', find: marked, replace: replacement }],
        },
      },
      {
        name: 'edit_office',
        args: {
          assetId,
          outputName: 'thread-response.docx',
          replies: { reviewId, items: [{ commentId: 'c-7', text: answer }] },
        },
      },
    ],
  };
  await ipc('send_message', {
    sessionId,
    requestId: randomUUID(),
    attachmentIds: [assetId],
    message:
      'Read comments. Save two copies, one revising the marked phrase, another only replying to the comment.',
  });
  await page.locator('.message-assistant').filter({ hasText: exchange.completion }).waitFor();
  assert.equal(requests.length, beforeMarks + 4);
  for (const [index, token] of [reviewId, 'editedCommentIds', 'repliesAdded'].entries()) {
    const receipt = JSON.parse(requests[beforeMarks + index + 1]).messages.at(-1);
    assert.equal(receipt.role, 'tool');
    assert(JSON.stringify(receipt.content).includes(token));
  }
  for (const name of ['targeted-phrase.docx', 'thread-response.docx']) {
    const result = (await ipc('get_snapshot')).assets.find((a: any) => a.name === name);
    assert(result?.hasOriginal);
    const source = { assetId: result.id };
    const back = await ipc('office_action', { sessionId, source, action: 'origin' });
    assert.deepEqual(Buffer.from(back.bytes), Buffer.from(reviewInput));
    const loaded = await ipc('office_action', { sessionId, source, action: 'open' });
    const data = new Uint8Array(loaded.bytes);
    const after = await readFeedback(data, 'docx');
    const root = after.items.find((e) => e.id === 'c-7')!;
    assert(root && !root.resolved);
    assert.equal(root.quote, name === 'targeted-phrase.docx' ? replacement : marked);
    const hits = await readOffice(data, 0, undefined, { query: marked });
    assert((hits.blocks as any[]).some((e) => e.table === 1 && e.text.includes(marked)));
    const comments = after.items.filter((e) => e.parentId === 'c-7');
    if (name === 'thread-response.docx') {
      assert.equal(comments.length, 2);
      assert.equal(comments[1].author, 'Waven');
      assert.equal(comments[1].body, answer);
    } else assert.equal(comments.length, 1);
  }
  console.log(
    'Verified Pi edits only the quoted occurrence and saves a separate threaded reply with original bytes intact.',
  );

  // Exercise the actual renderer → host → bundled Pi bridge. A text-only
  // provider receives the reference, yet the original image is used locally.
  settings.provider.vision = false;
  settings.modelProviders[0].models[0].vision = false;
  await ipc('save_settings', { settings, apiKey: randomUUID() });
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const start = requests.length;
  await page.locator('.desktop-composer input[type="file"]').first().setInputFiles({
    name: 'figure.png',
    mimeType: 'image/png',
    buffer: png,
  });
  const mode = page.locator('.attachment-mode');
  await mode.click();
  assert.equal(await mode.getAttribute('aria-pressed'), 'true');
  const figure = (await ipc('get_snapshot')).assets.find((a: any) => a.name === 'figure.png');
  assert(figure?.id);
  const imageAssetId = figure.id;
  const sheetId = attachments[1].id;
  exchange = {
    completion: 'Checked original figure and sheet.',
    actions: [
      {
        name: 'create_office',
        args: {
          format: 'docx',
          outputName: 'figure.docx',
          title: 'Results',
          blocks: [
            { kind: 'heading', text: 'Methods' },
            { kind: 'image', imageAssetId, caption: 'Figure 1' },
            {
              kind: 'table',
              rows: [
                ['Label', 'Value'],
                ['Sample', 200],
              ],
            },
          ],
        },
      },
      {
        name: 'create_office',
        args: {
          format: 'pptx',
          outputName: 'figure.pptx',
          title: 'Presentation',
          slides: [{ title: 'Study', bullets: [], imageAssetId, notes: 'Original figure.' }],
        },
      },
      { name: 'read_file', args: { assetId: sheetId } },
      {
        name: 'edit_office',
        args: {
          assetId: sheetId,
          outputName: 'calculated.xlsx',
          cells: [{ sheet: 'Survey', cell: 'C2', expression: '=B2*1.5' }],
        },
      },
    ],
  };
  const draft = page.locator('.chat-input-textarea:visible').first();
  await draft.fill(
    'Place the figure in Word and PowerPoint and calculate the total using the prior survey.',
  );
  await draft.press('Enter');
  await page
    .locator('.message-assistant')
    .filter({ hasText: exchange.completion })
    .waitFor({ timeout: 90000 });
  const sent = requests.slice(start);
  assert.equal(sent.length, 5);
  for (const text of sent) {
    assert(text.includes('layoutOnly') && text.includes(imageAssetId));
    assert(
      !text.includes(png.toString('base64')) &&
        !text.includes('data:image/') &&
        !text.includes('dataBase64'),
    );
  }
  const output = (await ipc('get_snapshot')).assets;
  const content = async (name: string) => {
    const file = output.find((a: any) => a.name === name);
    assert(file, 'Missing generated ' + name);
    return Buffer.from(
      (await ipc('office_action', { sessionId, source: { assetId: file.id }, action: 'open' }))
        .bytes,
    );
  };
  for (const name of ['figure.docx', 'figure.pptx']) {
    const parts = await readOfficeArchive(await content(name));
    const images = [...parts].filter(([part]) => part.includes('/media/'));
    assert.equal(images.length, 1);
    assert.deepEqual(Buffer.from(images[0][1]), png);
  }
  const outline = await readOffice(await content('figure.docx'), 0, undefined, { outline: true });
  assert.equal((outline.blocks as any[])[1].text, 'Methods');
  const sheet = await readOffice(await content('calculated.xlsx'));
  assert.equal((sheet.blocks as any[]).find((c) => c.cell === 'C2')?.value, 300);
  await page
    .locator('.message-user .message-file')
    .filter({ hasText: 'figure.png' })
    .locator('button')
    .last()
    .click();
  assert.equal(await mode.getAttribute('aria-pressed'), 'true');
  await page.locator('.attachment-remove').click();
  console.log(
    'Verified text-only Pi layout, image bytes in Word and PowerPoint, reattachment privacy and bundled Excel recalculation.',
  );

  // Use the normal quit path. A forced app.exit() while a debugger is attached
  // can hang the macOS process and bypass shutdown of host-owned resources.
  const processUnderTest = nativeChild ?? child!;
  const exited = closed ?? once(processUnderTest, 'exit');
  // macOS can keep the native process around long after the last window
  // closes (also reproducible with an empty Electron BrowserWindow). Keep
  // the interactive deadline separate, and require an actual clean exit.
  const quitStarted = Date.now();
  const windows = page
    .context()
    .pages()
    .filter((p) => p.url().startsWith('dlow://app/'));
  assert(windows.includes(page));
  const bailout = setTimeout(() => processUnderTest.kill('SIGKILL'), 180000);
  try {
    await Promise.all([
      ...windows.map((p) => p.waitForEvent('close', { timeout: 20000 })),
      ipc('quit_app').catch((error) => {
        if (!page.isClosed() && !String(error).includes('has been closed')) throw error;
      }),
    ]);
    const closedAt = Date.now();
    console.log(`Verified ${windows.length} window(s) closed after ${closedAt - quitStarted} ms.`);
    const [code, signal] = await exited;
    assert.equal(code, 0, 'Office smoke could not quit cleanly. Exit signal ' + signal);
    console.log(
      `Verified clean shutdown after another ${Date.now() - closedAt} ms with no pending edit or further confirmation.`,
    );
  } finally {
    clearTimeout(bailout);
  }
} finally {
  service.closeAllConnections();
  service.close();
  await browser?.close().catch(() => {});
  if (nativeChild) {
    const remaining = nativeChild;
    if (remaining.exitCode === null && remaining.signalCode === null) {
      const exited = once(remaining, 'exit');
      remaining.kill('SIGKILL');
      await exited.catch(() => {});
    }
  }
  if (child && closed) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const timeout = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 5000);
    await closed.catch(() => {});
    clearTimeout(timeout);
  }
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
