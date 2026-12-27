import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Page, ElectronApplication } from 'playwright-core';
import { createOffice, readOfficeArchive } from '../packages/capabilities/src/office';

async function proof(page: Page, name: string) {
  const path = process.env.WAVEN_OFFICE_PROOF_DIR;
  if (path) await page.screenshot({ scale: 'css', path: join(path, name + '.png') });
}

export async function selectVoice(page: Page) {
  const nav = page.locator('.os-rail nav button');
  const pane = page.locator('.os-pane:visible');
  await nav.nth(1).click();
  await pane
    .locator('article')
    .filter({ hasText: 'Study visits' })
    .getByRole('button', { name: /^(Reference|参考)$/ })
    .click();
  await nav.first().click();
  await pane.locator('.os-voice summary').click();
  await pane.locator('.os-voice select').selectOption('2');
  assert.equal(await pane.locator('.os-selection-heading').count(), 2);
  await pane.getByRole('button', { name: /^(Keep my voice|保留我的语气)$/ }).click();
  assert.match(await pane.locator('textarea').inputValue(), /Keep characteristic|有个人特点/);
  await proof(page, 'voice');
}

export async function checkDesign(page: Page, app?: ElectronApplication) {
  const pane = page.locator('.os-pane:visible');
  const action = (name: RegExp) => pane.getByRole('button', { name });
  await action(/Turn selections into defense slides|用这些选区制作答辩/).click();
  const source = pane.locator('.os-scope');
  assert.equal(await source.locator('details').count(), 1);
  assert(!(await source.textContent())?.includes('Study visits'));
  await action(/Start locally from excerpts|在本机用摘录起稿/).click();
  const current = pane.locator('.os-slide-actions select').first();
  const layout = pane.locator('.os-slide-actions select').last();
  const preview = page.locator('.os-stage .os-slide-proof');
  const fields = pane.locator('.os-slide-edit textarea');
  await fields.first().waitFor();
  assert.equal(await fields.nth(1).inputValue(), '');
  assert.equal(await fields.nth(2).inputValue(), '');
  await action(/^(Journal|书刊)$/).click();
  await fields.first().fill('两套计数方式会得到同一个答案吗？');
  await fields.nth(1).fill('这里比较的是同一组到访记录。');
  await layout.selectOption('comparison');
  await pane.locator('.os-deck-footer .os-primary:disabled').waitFor();
  await fields.nth(2).fill('门口的计数器按次累计。\n登记表按读者编号去重。');
  await fields.nth(3).fill('保留原始口径。\n请分别核对两项记录。');
  await pane.locator('.os-deck-footer .os-primary:enabled').waitFor();
  await action(/^(Move points to notes|把要点移入备注)$/).click();
  assert((await fields.nth(3).inputValue()).includes('去重'));
  await action(/^(Restore points|还原要点)$/).click();
  assert.equal(await layout.inputValue(), 'comparison');
  await action(/^(Add slide|在后面加一页)$/).click();
  assert.equal(await current.inputValue(), '1');
  await action(/^(Remove slide|移除此页)$/).click();
  await action(/^(Undo removal|撤回移除)$/).click();
  assert.equal(await current.inputValue(), '1');
  await action(/^(Remove slide|移除此页)$/).click();
  await proof(page, 'pre-back');
  await action(/^(Back|返回|后退|Back to selections|返回选段)$/).click();
  await action(/^(Cancel|取消)$/).click();
  if (app) {
    const win = await app.browserWindow(page);
    const original = await win.evaluate((w) => w.getContentSize());
    const resize = async (a: number, b: number) => {
      const size = await win.evaluate(
        (w, [x, y]) => {
          w.setContentSize(x, y, false);
          return w.getContentSize();
        },
        [a, b],
      );
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, size);
      return size[0];
    };
    for (const [w, h] of [
      [1280, 780],
      [918, 590],
      [760, 520],
      [1180, 676],
    ]) {
      const width = await resize(w, h);
      const toggle = page.locator('.os-top [aria-expanded]');
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
      await pane.locator('.os-designs').scrollIntoViewIfNeeded();
      assert(await pane.evaluate((p) => p.scrollWidth <= p.clientWidth + 1));
      if (width < 900) {
        await proof(page, 'deck-panel-' + w);
        await action(/^(Slide preview|预览幻灯片)$/).click();
        await pane.waitFor({ state: 'hidden' });
      }
      await preview.waitFor();
      assert((await preview.textContent())?.includes('计数方式'));
      assert.equal(await preview.locator('rect').getAttribute('fill'), '#FAF7EF');
      assert(
        await preview.evaluate((svg) => {
          const container = svg.closest('.os-stage')!.getBoundingClientRect();
          const box = svg.getBoundingClientRect();
          return (
            box.width > 220 &&
            box.left >= container.left - 1 &&
            box.right <= container.right + 1 &&
            box.bottom <= container.bottom + 1 &&
            box.top >= container.top - 1 &&
            Math.abs(box.width / box.height - 16 / 9) < 0.01
          );
        }),
      );
      await proof(page, 'deck-' + w);
      if (width < 900)
        await page
          .locator('.os-stage')
          .getByRole('button', { name: /^(Edit slide|编辑本页)$/ })
          .click();
    }
    await resize(original[0], original[1]);
  }
  // Insert the picture explicitly, after the model/outline step, in the real worker.
  // Check a rejected image, then page moves, undo and native package contents.
  const picker = pane.locator('.os-illustrate');
  await picker.locator('summary').click();
  const file = picker.locator('input[type=file]');
  await file.setInputFiles({
    name: 'not-an-image.png',
    mimeType: 'image/png',
    buffer: Buffer.from('invalid'),
  });
  await picker.getByText(/40 megapixels|4000 万像素/).waitFor();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  await file.setInputFiles({ name: 'private-name.png', mimeType: 'image/png', buffer: png });
  await preview.locator('image').waitFor({ state: 'attached' });
  assert.equal(await layout.inputValue(), 'auto');
  await picker.locator('input:not([type=file])').fill('Local illustration');
  await action(/^(Add slide|在后面加一页)$/).click();
  assert.equal(await current.inputValue(), '1');
  await action(/^(Move up|上移)$/).click();
  assert.equal(await current.inputValue(), '0');
  await action(/^(Remove slide|移除此页)$/).click();
  await preview.locator('image').waitFor({ state: 'attached' });
  await action(/^(Undo removal|撤回移除)$/).click();
  await action(/^(Remove slide|移除此页)$/).click();
  await preview.locator('image').waitFor({ state: 'attached' });
  await pane.locator('.os-deck-footer .os-primary').click();
  await page
    .locator('.os-message')
    .filter({ hasText: /Presentation saved|答辩 PPT 已保存/ })
    .waitFor();
  const bytes = await page.evaluate(async () => {
    const ipc = (window as any).dlowDesktop;
    const state = await ipc.invoke('get_snapshot', {});
    const asset = state.assets.find((a: { name: string }) =>
      /^(Thesis defense|毕业答辩)\.pptx$/.test(a.name),
    );
    return (
      await ipc.invoke('office_action', {
        action: 'open',
        sessionId: state.activeSessionId,
        source: { assetId: asset.id },
      })
    ).bytes;
  });
  const parts = await readOfficeArchive(new Uint8Array(bytes));
  const slide = Buffer.from(parts.get('ppt/slides/slide1.xml')!).toString();
  const notes = Buffer.from(parts.get('ppt/notesSlides/notesSlide1.xml')!).toString();
  assert(slide.includes('FAF7EF') && slide.includes('登记表按读者编号去重'));
  assert(
    notes.includes('保留原始口径') && notes.includes('请分别核对') && notes.includes('paper.docx'),
  );
  assert(!notes.includes('Study visits'));
  assert(slide.includes('<p:pic>') && slide.includes('Local illustration'));
  assert(!slide.includes('private-name') && !notes.includes('private-name'));
  assert([...parts.keys()].some((s) => /^ppt\/media\/.*\.png$/.test(s)));
  await page.getByRole('button', { name: /^(Keep editing draft|继续调整草稿)$/ }).click();
  await preview.locator('image').waitFor({ state: 'attached' });
  assert.equal(await fields.first().inputValue(), '两套计数方式会得到同一个答案吗？');
  await fields.first().fill('同一组记录，两种口径');
  await pane.locator('.os-deck-footer .os-primary').click();
  await page
    .locator('.os-message')
    .filter({ hasText: /\(2\)\.pptx/ })
    .waitFor();
  const variants = await page.evaluate(async () => {
    const ipc = (window as any).dlowDesktop;
    const state = await ipc.invoke('get_snapshot', {});
    const assets = state.assets.filter((a: { name: string }) =>
      /^(Thesis defense|毕业答辩)( \(2\))?\.pptx$/.test(a.name),
    );
    return Promise.all(
      assets.map(async (a: { id: string; name: string }) => ({
        name: a.name,
        bytes: (
          await ipc.invoke('office_action', {
            action: 'open',
            sessionId: state.activeSessionId,
            source: { assetId: a.id },
          })
        ).bytes,
      })),
    );
  });
  assert.equal(variants.length, 2);
  for (const variant of variants) {
    if (variant.name.endsWith(' (2).pptx')) {
      const second = await readOfficeArchive(new Uint8Array(variant.bytes));
      const content = Buffer.from(second.get('ppt/slides/slide1.xml')!).toString();
      assert(content.includes('同一组记录，两种口径') && content.includes('Local illustration'));
    } else assert.deepEqual(Buffer.from(variant.bytes), Buffer.from(bytes));
  }
  await page.getByRole('button', { name: /^(Keep editing draft|继续调整草稿)$/ }).click();
  await preview.locator('image').waitFor({ state: 'attached' });
  if (!(await picker.evaluate((el) => (el as HTMLDetailsElement).open)))
    await picker.locator('summary').click();
  await action(/^(Remove picture|移除插图)$/).click();
  await action(/^(Move points to notes|把要点移入备注)$/).click();
  const choice = pane.locator('.os-table-choice');
  await choice.locator('summary').click();
  await action(/^(Paste cells|粘贴单元格)$/).click();
  const useCells = action(/^(Use pasted cells|使用粘贴的单元格)$/);
  await choice.locator('textarea').fill('missing header');
  await useCells.click();
  await choice.getByRole('status').waitFor();
  await choice
    .locator('textarea')
    .fill('编号\t次数\t备注\n001\t302\t不导出\n002\t199\t不显示\n003\t170\t也不显示');
  await useCells.click();
  await choice.locator('thead input').last().uncheck();
  await choice.locator('tbody input').nth(1).uncheck();
  await choice.locator('select').selectOption('3');
  await choice.locator('input[type=text]').fill('Sheet 4, A1:C4');
  assert((await preview.textContent())!.includes('003'));
  assert(!(await preview.textContent())!.includes('199'));
  await choice.locator('thead input').first().uncheck();
  await pane.locator('.os-deck-footer .os-primary:disabled').waitFor();
  const stage = page.locator('.os-stage');
  const grid = stage.locator('.os-stage-grid');
  await grid.locator('thead input').first().check();
  assert(await choice.locator('thead input').first().isChecked());
  await grid.getByRole('button', { name: /^(Column chart|柱形图)$/ }).click();
  await stage.getByRole('button', { name: /^(Show slide|查看本页)$/ }).click();
  await preview.waitFor();
  await stage.getByRole('button', { name: /^(Choose cells|选择行列)$/ }).click();
  assert.equal(await grid.locator('tbody input:checked').count(), 2);
  await grid.locator('.os-grid-scroll').press('Escape');
  await preview.waitFor();
  assert(await stage.evaluate((el) => el === document.activeElement));
  await preview.locator('g[data-chart="column"]').waitFor({ state: 'attached' });
  await choice.locator('thead input').last().check();
  const problem = page.locator('.os-slide-issue');
  await problem.locator('td[data-problem=true]').waitFor();
  await problem.getByRole('button', { name: /Review selected cells|核对所选单元格/ }).click();
  await choice.locator('td[data-problem=true]:focus').waitFor();
  await choice.locator('thead input').last().uncheck();
  await choice.getByRole('button', { name: /^(Line chart|折线图)$/ }).click();
  await preview.locator('g[data-chart="line"]').waitFor({ state: 'attached' });
  assert.equal(await preview.locator('circle').count(), 2);
  await choice.getByRole('button', { name: /^(Table|表格)$/ }).click();
  assert.equal(await choice.locator('select').inputValue(), '3');
  await proof(page, 'pasted-table');
  await pane.locator('.os-deck-footer .os-primary').click();
  await page
    .locator('.os-message')
    .filter({ hasText: /\(3\)\.pptx/ })
    .waitFor();
  const exported = await page.evaluate(async () => {
    const api = (window as any).dlowDesktop;
    const state = await api.invoke('get_snapshot', {});
    const asset = state.assets.find((a: { name: string }) => / \(3\)\.pptx$/.test(a.name));
    return (
      await api.invoke('office_action', {
        action: 'open',
        sessionId: state.activeSessionId,
        source: { assetId: asset.id },
      })
    ).bytes;
  });
  const third = await readOfficeArchive(new Uint8Array(exported));
  const native = Buffer.from(third.get('ppt/slides/slide1.xml')!).toString();
  const references = Buffer.from(third.get('ppt/notesSlides/notesSlide1.xml')!).toString();
  assert(native.includes('<a:tbl>') && native.includes('>003<') && native.includes('>302<'));
  assert(!native.includes('>199<') && !native.includes('不导出') && !native.includes('<p:pic>'));
  assert(references.includes('Sheet 4, A1:C4') && references.includes('1, 3 / 3'));
  console.log(
    'Verified writing voice isolation, live layout, undo, separate PPTX drafts and editable tables with explicit cell selection.',
  );
}

export async function checkThesisNavigation(
  page: Page,
  sessionId: string,
  ipc: (name: string, args?: Record<string, unknown>) => Promise<any>,
) {
  const title = 'Records under review';
  const paragraph =
    '17 时平均每天多出 5.13 次。这个差额采用两个钟点都有记录的日期。只要把两列按日期对齐，就能看到空白出现在八月的哪一天。先在日历上标出这一天，再把前后两个时段的原始记录排在一起。保留全部日期时，缺少一行对月合计的影响与对日均值的影响不同。这里暂时移出这一天，两个时段就有了相同的分母。按这一口径，18 时共计 14,038 次。';
  const changed = paragraph.replace('每天多出', '每月少了').replace('14,038 次', '14,038 人');
  const bytes = await createOffice(
    {
      format: 'docx',
      title,
      blocks: [
        { kind: 'cover', text: '论文示例', details: ['For local verification'] },
        { kind: 'contents', text: 'Contents', pageBreakBefore: true },
        ...['Observations', 'August records', 'Calendar totals', 'Further questions'].flatMap(
          (name, n) => [
            { kind: 'heading' as const, text: name, pageBreakBefore: true },
            ...Array.from({ length: 7 }, (_, j) => ({
              kind: 'paragraph' as const,
              text:
                n === 0 && j === 0
                  ? paragraph
                  : 'Observation ' +
                    n +
                    ' / ' +
                    j +
                    ' – Comparing times requires a common set of dates.',
            })),
          ],
        ),
        { kind: 'paragraph', text: 'Table B.1 compares two time slots.' },
        {
          kind: 'table',
          caption: '表 B-1　Evening counts',
          rows: [
            ['Hour', 'Trips'],
            ['17', '14,208'],
            ['18', '14,038'],
          ],
        },
        { kind: 'image', imageAssetId: 'test', alt: 'image check', caption: 'Figure C-1　August' },
      ],
    },
    async () => ({
      extension: 'png',
      bytes: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    }),
  );
  const name = 'navigation.docx';
  await ipc('upload_asset', { sessionId, name, dataBase64: Buffer.from(bytes).toString('base64') });
  await page.locator('.file-card').filter({ hasText: name }).locator('button').first().click();
  const meter = page.locator('.os-page-step input');
  await meter.waitFor();
  const toggle = page.locator('.os-top [aria-expanded]');
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await page.locator('.os-rail nav button').nth(1).click();
  const row = page
    .locator('.os-pane:visible article')
    .filter({ hasText: 'August records' })
    .filter({ hasText: /Automatic contents|自动目录/ })
    .first();
  assert.equal(await row.getByRole('button', { name: /^(Revise|修改)$/ }).count(), 0);
  await row.getByRole('button', { name: /Go to heading|定位正文标题/ }).click();
  const at = async (n: number) =>
    page.waitForFunction(
      (n) => {
        const field = document.querySelector<HTMLInputElement>('.os-page-step input');
        return field && field.value === String(n) && !document.querySelector('.os-top .spin');
      },
      n,
      { timeout: 8000 },
    );
  await at(4);
  await page.locator('.os-read-text').click();
  await page
    .locator('.os-reader-body [data-current=true]')
    .filter({ hasText: 'August records' })
    .waitFor({ timeout: 5000 });
  const slot = page.locator('.os-reading-figure');
  await slot.scrollIntoViewIfNeeded();
  const image = slot.locator('img');
  await image.waitFor({ timeout: 7000 });
  await image.evaluate((img: HTMLImageElement) => img.decode());
  assert.equal(await image.getAttribute('alt'), 'Figure C-1 August');
  assert.equal(await slot.locator('[data-text-index]').count(), 0);
  await slot.getByRole('button', { name: /放大图片|Enlarge picture/ }).click();
  assert.equal(await slot.locator('button').getAttribute('aria-expanded'), 'true');
  await slot.getByRole('button', { name: /缩小图片|Reduce picture/ }).click();
  await page.locator('.os-reader-body [data-current=true]').scrollIntoViewIfNeeded();
  await page.locator('.os-reader-bar button').first().click();
  await at(4);
  await meter.fill('9999');
  await meter.press('Enter');
  assert.equal(await meter.getAttribute('aria-invalid'), 'true');
  await meter.press('Escape');
  await at(4);
  await meter.fill('３');
  await meter.press('Enter');
  await at(3);
  await proof(page, 'chapter-navigation');
  const pane = page.locator('.os-pane:visible');
  const action = (name: RegExp) => pane.getByRole('button', { name });
  await pane
    .locator('article')
    .filter({ hasText: '5.13' })
    .getByRole('button', { name: /^(Revise|修改)$/ })
    .click();
  await page.locator('.os-rail nav button').first().click();
  await action(/^(Manual revision|手动修改)$/).click();
  await pane
    .getByRole('textbox', { name: /^(Manual revision|手动修改)$/ })
    .fill(paragraph.replace('平均每天', '每天平均'));
  await action(/^(Compare changes|对比修改)$/).click();
  const selected = pane.locator('.os-diff input[type=checkbox]');
  assert(await selected.isChecked());
  await action(/^(Edit suggestion|编辑建议)$/).click();
  await pane.locator('.os-diff textarea').fill(changed);
  await action(/^(Keep my wording|采用我的表述)$/).click();
  assert.equal(await pane.locator('.os-diff .os-warning').count(), 2);
  assert(!(await selected.isChecked()));
  assert(await pane.locator('.os-bottom .os-primary').isDisabled());
  const pair = pane.locator('.os-revision-pair');
  assert.equal(await pair.locator('del').textContent(), paragraph);
  assert.equal(await pair.locator('ins').textContent(), changed);
  assert.equal(await pair.locator('ins [data-change]').count(), 2);
  assert.equal(await pair.locator('ins [data-active=true]').innerText(), '每月少了');
  await proof(page, 'claim-review');
  const beforePage = await meter.inputValue();
  await action(/^(Next edit|下一处改动)$/).click();
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('.os-revision-pair [data-active=true]')).every((span) => {
      const bounds = span.parentElement!.getBoundingClientRect(),
        b = span.getBoundingClientRect();
      return b.top >= bounds.top - 1 && b.bottom <= bounds.bottom + 1;
    }),
  );
  assert.equal(await pair.locator('ins [data-active=true]').innerText(), '人');
  assert(await pair.locator('del').evaluate((el) => el.scrollTop > 10));
  assert.equal(await meter.inputValue(), beforePage);
  await proof(page, 'claim-last');
  await action(/^(Previous edit|上一处改动)$/).click();
  assert.equal(await pair.locator('ins').evaluate((el) => el.scrollTop), 0);
  await action(/^(Discard|丢弃|放弃)$/).click();
  await page.locator('.os-rail nav button').nth(1).click();
  await action(/^(Figures and tables|图表关联)$/).click();
  const query = pane.locator('.os-search input');
  await query.fill('表Ｂ－１');
  const match = pane.locator('article').filter({ hasText: 'Evening counts' });
  await match.waitFor();
  assert.equal(await pane.locator('article').count(), 1);
  assert.doesNotMatch(await pane.innerText(), /没有匹配项|No matches/);
  await match.locator('details summary').click();
  await match.getByText('Table B.1 compares two time slots.').waitFor();
  await proof(page, 'table-link');
  await action(/Make a slide with this table|用这张表做 PPT/).click();
  const titleField = pane.locator('.os-slide-edit textarea').first();
  assert.equal(await titleField.inputValue(), 'Evening counts');
  const proofText = await page.locator('.os-stage .os-slide-proof').textContent();
  assert.match(proofText!, /14,208/);
  assert.match(proofText!, /14,038/);
  assert.doesNotMatch(proofText!, /5\.13/);
  await proof(page, 'table-link-slide');
  await action(/Back to selections|返回选段/).click();
  await action(/^(Discard|丢弃|放弃)$/).click();
  assert.equal(await pane.locator('.os-selection-heading').count(), 2);
  await page.locator('.os-top button').first().click();
  await page.locator('.office-studio').waitFor({ state: 'hidden' });
  console.log(
    'Verified automatic contents, page entry, word-level differences and one-slide export preview from a cross-referenced table.',
  );
}
