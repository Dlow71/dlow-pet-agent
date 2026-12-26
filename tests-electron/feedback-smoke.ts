import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';
import { readFeedback } from '../packages/capabilities/src/office';
import {
  marked,
  replacement,
  reviewedPdf,
  reviewedWord,
  noteText,
  replyText,
} from '../packages/capabilities/test/review-documents';

// Run in both the isolated development desktop and the mounted, unmodified app.
export async function checkFeedback(
  page: Page,
  sessionId: string,
  ipc: (name: string, args?: Record<string, unknown>) => Promise<any>,
  requests: string[],
) {
  const original = await reviewedWord();
  const upload = (name: string, bytes: Uint8Array) =>
    ipc('upload_asset', {
      name,
      sessionId,
      dataBase64: Buffer.from(bytes).toString('base64'),
    });
  const paper = await upload('marked-draft.docx', original);
  const pdf = await upload('review-notes.pdf', reviewedPdf());
  const twin = await upload('re-imported.pdf', reviewedPdf());
  await upload(twin.name, reviewedPdf());
  const restricted = await upload('restricted.docx', await reviewedWord('protected'));
  const pane = page.locator('.os-pane:visible');
  const open = async (name: string) => {
    await page.locator('.file-card').filter({ hasText: name }).locator('button').first().click();
    await page.locator('.os-rail').waitFor({ state: 'attached' });
    const opener = page.locator('.os-top [aria-expanded]');
    if ((await opener.getAttribute('aria-expanded')) === 'false') await opener.click();
    await pane.locator('.os-mark').first().waitFor();
  };
  const close = async () => {
    await page.locator('.os-top button').first().click();
    await page.locator('.office-studio').waitFor({ state: 'hidden' });
  };
  await open(restricted.name);
  const textView = page.locator('.os-reading');
  await textView.waitFor();
  assert((await textView.innerText()).includes('Total visits'));
  assert.equal(await page.locator('.os-word,.os-top .os-primary').count(), 0);
  await pane.locator('[data-entry="c-7"] .os-link').first().click();
  await textView.locator('[data-current=true]').filter({ hasText: marked }).waitFor();
  assert.equal(
    await pane.getByRole('button', { name: /连同原句审阅|Review with text/ }).count(),
    0,
  );
  await close();
  await open(paper.name);
  await page.locator('.os-word canvas').first().waitFor({ state: 'attached' });
  const beforeChecks = requests.length;
  const nav = page.locator('.os-rail nav button');
  await nav.filter({ hasText: /导航|Navigate/ }).click();
  await pane.getByRole('button', { name: /论文检查|Checks/ }).click();
  const report = pane.locator('.os-submission');
  await report.waitFor();
  assert.match(
    await report.innerText(),
    /(批注含回复|Comments incl. replies) 3.*(修订|Revisions) 2/,
  );
  await report.locator('details summary').first().click();
  assert.match(await report.innerText(), /审阅者信息|Reviewer information/);
  assert(!(await report.innerText()).includes('Reviewer B'));
  await report.locator('button.os-link').first().click();
  assert.equal(requests.length, beforeChecks);
  const batch = pane.locator('.os-batch-feedback .os-primary');
  await batch.waitFor();
  assert((await batch.innerText()).includes('2'));
  const priorRequests = requests.length;
  await batch.click();
  assert.equal(await pane.locator('.os-scope article').count(), 4);
  assert.equal(await pane.getByRole('button', { name: /手动修改|Manual revision/ }).count(), 2);
  assert.equal(requests.length, priorRequests);
  const handoff = pane.getByRole('button', { name: /带到对话|Continue in chat/ });
  const draft = page.locator('.chat-input-textarea:visible').first();
  const instruction = 'Cross-check comments and local data.';
  await pane.locator('textarea').fill(instruction);
  await handoff.click();
  await draft.waitFor();
  assert.equal((await draft.inputValue()).split(instruction).length, 2);
  const cards = page.locator('.composer-attachment');
  await cards.first().waitFor();
  assert.equal(await cards.count(), 1);
  const file = (await ipc('get_snapshot')).assets.find(
    (a: any) => a.extension === 'txt' && a.name.includes('marked-draft'),
  );
  const excerpts = JSON.stringify(await ipc('preview_asset', { id: file.id }));
  assert(excerpts.includes(noteText) && excerpts.includes(marked));
  assert(!excerpts.includes(instruction) && !excerpts.includes(paper.id));
  assert.equal(requests.length, priorRequests);
  await draft.fill('Keep this draft in place.');
  await page.locator('.conversation-resources-trigger').click();
  await page
    .locator('.sidebar-tools-list button')
    .filter({ hasText: /附件与产物|Attachments and outputs/ })
    .click();
  await open(paper.name);
  const mark = pane.locator('[data-entry="c-7"]');
  assert((await mark.innerText()).includes(noteText));
  await mark.locator('summary').click();
  assert((await mark.innerText()).includes(replyText));
  await mark.locator('input').click();
  await page.waitForFunction(() =>
    document.querySelector<HTMLInputElement>('[data-entry="c-7"] input:checked:enabled'),
  );
  await mark.getByRole('button', { name: /连同原句审阅|Review with text/ }).click();
  assert.equal(await pane.locator('.os-scope article').count(), 2);
  await pane.getByRole('button', { name: /手动修改|Manual revision/ }).click();
  assert.equal(await pane.locator('textarea').inputValue(), marked);
  await pane.locator('textarea').fill(replacement);
  await pane.locator('.os-primary').click();
  await pane.locator('.os-bottom .os-primary').click();
  await page
    .locator('.os-message')
    .filter({ hasText: /回读核验并应用|Verified and applied/ })
    .waitFor();
  await page.locator('.os-mark-count').click();
  await mark.filter({ hasText: replacement }).waitFor();
  await page.waitForFunction(() => document.querySelector('[data-entry="c-7"] input:checked'));
  const updated = await page.evaluate(
    async ({ sessionId, assetId }) => {
      const invoke = (action: string, options = {}) =>
        (window as any).dlowDesktop.invoke('office_action', {
          action,
          sessionId,
          source: { assetId },
          ...options,
        });
      const file = await invoke('open');
      return Array.from((await invoke('history', { version: file.versions[0].id })) as Uint8Array);
    },
    { sessionId, assetId: paper.id },
  );
  const notes = await readFeedback(new Uint8Array(updated), 'docx');
  assert.equal(notes.items[0].quote, replacement);
  assert.equal(notes.items[1].parentId, notes.items[0].id);
  assert.equal(notes.items.filter((e) => e.author === 'Reviewer B').length, 2);
  await close();
  await open(paper.name);
  await page.waitForFunction(() => document.querySelector('[data-entry="c-7"] input:checked'));
  assert((await mark.innerText()).includes(marked));
  await pane.locator('.os-feedback-source button').first().click();
  const twins = pane.locator('.os-feedback-picker .os-link').filter({ hasText: twin.name });
  await twins.first().waitFor();
  const filter = pane.locator('.os-feedback-picker input');
  await filter.fill(twin.name);
  // The first Word page may finish loading after the user starts searching.
  // Use the keyboard directly so a locator cannot accidentally restore focus.
  await page.locator('.os-word .os-fit:enabled').waitFor({ state: 'attached' });
  assert(await filter.evaluate((item) => item === document.activeElement));
  await page.keyboard.press('End');
  await page.keyboard.press('Space');
  assert.equal(await filter.inputValue(), twin.name + ' ');
  assert.equal(await page.locator('.os-top [data-dirty]').getAttribute('data-dirty'), 'false');
  await page.keyboard.press('ArrowDown');
  assert(await twins.first().evaluate((item) => item === document.activeElement));
  await page.keyboard.press('ArrowDown');
  assert(await twins.nth(1).evaluate((item) => item === document.activeElement));
  await page.keyboard.press('Home');
  assert(await twins.first().evaluate((item) => item === document.activeElement));
  await page.keyboard.press('ArrowUp');
  assert(await filter.evaluate((item) => item === document.activeElement));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  assert(await twins.nth(1).evaluate((item) => item === document.activeElement));
  await page.keyboard.press('Escape');
  await pane.locator('.os-feedback-picker').waitFor({ state: 'hidden' });
  const choose = pane.locator('.os-feedback-source button').first();
  assert(await choose.evaluate((button) => button === document.activeElement));
  await choose.click();
  await twins.first().waitFor();
  assert.equal(await twins.count(), 2);
  assert.match(await twins.nth(0).innerText(), /(相同内容|Identical copy) 2\/2/);
  assert.match(await twins.nth(1).innerText(), /(相同内容|Identical copy) 1\/2/);
  await twins.nth(1).click();
  const pdfMark = pane.locator('[data-entry="7R"]');
  await pdfMark.getByRole('button', { name: /连同原句审阅|Review with text/ }).waitFor();
  await pdfMark.locator('.os-link').first().click();
  await page.locator('.os-pdf-overlay canvas').waitFor();
  await page.locator('.os-pdf-overlay .os-pdf-controls button').first().click();
  await page.locator('.os-pdf-overlay').waitFor({ state: 'hidden' });
  await pdfMark.getByRole('button', { name: /连同原句审阅|Review with text/ }).click();
  assert((await pane.locator('.os-scope').innerText()).includes(noteText));
  // Two byte-identical imports have separate progress. A link in an
  // excerpt should return to the selected copy, even with the same digest.
  await nav.filter({ hasText: /批注|Feedback/ }).click();
  await pane.locator('.os-feedback-source button').first().click();
  await twins.nth(0).click();
  await pane.locator('.os-feedback-version').filter({ hasText: '2/2' }).waitFor();
  await nav.filter({ hasText: /审阅|Review/ }).click();
  await pane.locator('.os-scope article').last().locator('.os-link').first().click();
  await pane.locator('[data-entry="7R"][data-chosen=true]').waitFor();
  await pane.locator('.os-feedback-version').filter({ hasText: '1/2' }).waitFor();
  await close();
  console.log(
    'Verified Word review threads, original revisions, exact reattachment, progress and comparison with a marked PDF.',
  );
  const before = requests.length;
  const sources = await upload('numbered-sources.docx', await reviewedWord('sources'));
  await open(sources.name);
  await nav.filter({ hasText: /导航|Navigate/ }).click();
  await pane.getByRole('button', { name: /引文关联|Citations/ }).click();
  const block = pane
    .locator('article')
    .filter({ hasText: /文献编号重复|Duplicate reference number/ });
  await block.locator('summary').click();
  const review = block.getByRole('button', { name: /连同文献条目一起审阅|Review with citation/ });
  await review.waitFor();
  assert(await review.isDisabled());
  await block
    .locator('.os-citation-choice')
    .filter({ hasText: '到访统计说明' })
    .locator('[aria-pressed]')
    .click();
  await review.click();
  await pane.locator('.os-scope article').last().waitFor();
  const scopeText = await pane.locator('.os-scope').innerText();
  assert(
    scopeText.includes('月度到访口径') &&
      scopeText.includes('到访统计说明') &&
      !scopeText.includes('馆藏报告'),
  );
  assert.equal(requests.length, before);
  await close();
  await open(pdf.name);
  await page.locator('.os-pdf-sheet canvas').waitFor();
  const text = await pane.innerText();
  assert(text.includes(noteText));
  assert(!text.includes('Hidden note'));
  assert(!text.includes('Link text'));
  await pane.locator('[data-entry="13R"] .os-link').click();
  await page.locator('[data-mark="13R"][data-active=true]').waitFor();
  await page.locator('.os-pdf-controls button:has(.lucide-rotate-cw)').click();
  await page.locator('.os-pdf-sheet canvas').waitFor();
  await page.locator('.os-mark-snapshot').click();
  await pane.locator('img.os-review-crop').waitFor();
  const stamp = await pane
    .locator('img.os-review-crop')
    .evaluate(async (image: HTMLImageElement) => {
      await image.decode();
      const c = document.createElement('canvas');
      c.width = image.naturalWidth;
      c.height = image.naturalHeight;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
      let ink = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] - pixels[i + 1] > 60) ink++;
      return { w: c.width, h: c.height, ink };
    });
  assert(stamp.w > stamp.h && stamp.ink > 10, JSON.stringify(stamp));
  assert.equal(requests.length, before);
  await pane
    .locator('.os-scope article')
    .getByRole('button', { name: /移除|Remove/ })
    .click();
  assert.equal(await pane.locator('img.os-review-crop').count(), 0);
  await page.locator('.os-crop-action').click();
  const target = page.locator('[data-mark="13R"]');
  await target.scrollIntoViewIfNeeded();
  const b = await target.boundingBox();
  assert(b);
  await page.mouse.move(b.x - 3, b.y - 5);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width + 5, b.y + b.height + 5, { steps: 4 });
  await page.mouse.up();
  const image = await pane.locator('img.os-review-crop').getAttribute('src');
  assert(image?.startsWith('data:image/jpeg;base64,'));
  assert.equal(requests.length, before);
  await pane.locator('.os-bottom .os-primary').click();
  await pane.filter({ hasText: 'Visual review fixture' }).waitFor();
  assert.equal(requests.length, before + 1);
  const body = requests.at(-1)!;
  assert(body.includes(image!));
  assert.equal(body.split('data:image/jpeg;base64,').length, 2);
  assert(!body.includes(noteText));
  assert(!body.includes('Hidden note'));
  await pane.locator('.os-bottom button').first().click();
  await pane.locator('textarea').fill('Read the marked figure.');
  await handoff.click();
  await draft.waitFor();
  await cards.locator('img').waitFor();
  assert.equal(await cards.count(), 3);
  assert.equal(await cards.locator('img').getAttribute('src'), image);
  assert(
    (await draft.inputValue()).endsWith('Read the marked figure.\n\nKeep this draft in place.'),
  );
  assert.equal(requests.length, before + 1);
  await draft.fill('');
  for (let i = 0; i < 3; i++) await page.locator('.attachment-remove').first().click();
  console.log(
    'Verified local excerpt and image handoff, existing draft and attachment preserved, no automatic send.',
  );
  console.log(
    'Verified rotated PDF, hidden annotation filtering, explicit crop preview and exact image sent to loopback only.',
  );
  return pdf;
}
