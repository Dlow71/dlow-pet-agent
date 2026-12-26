import assert from 'node:assert/strict';
import type { ElectronApplication, Page } from 'playwright-core';

export async function checkOfficeWindow(app: ElectronApplication, page: Page) {
  const win = await app.browserWindow(page);
  assert.equal(await win.evaluate((w) => w.isVisible()), false);
  // Don't use a viewport override. That can leave the OS window smaller than
  // its content and conceal clipping in screenshots taken through CDP.
  const resize = async (width: number, height: number) => {
    const [x, y] = await win.evaluate(
      (w, [a, b]) => {
        w.setContentSize(a, b, false);
        return w.getContentSize();
      },
      [width, height],
    );
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [x, y]);
    return [x, y];
  };
  const assertPageFits = async () => {
    await page.waitForFunction(
      () => {
        const viewport = document.querySelector('.docx-editor__scroll-container');
        const paper = viewport?.querySelector('[data-docx-pages-host]')?.getBoundingClientRect();
        const box = viewport?.getBoundingClientRect();
        const bar = document.querySelector('.os-top');
        return (
          !!box &&
          !!paper &&
          !!bar &&
          paper.width > 100 &&
          paper.left >= box.left - 1 &&
          paper.right <= box.right + 1 &&
          Math.abs(paper.left - box.left - (box.right - paper.right)) <= 2 &&
          viewport!.scrollWidth <= viewport!.clientWidth + 1 &&
          bar.scrollWidth <= bar.clientWidth + 1 &&
          document.documentElement.scrollWidth <= innerWidth
        );
      },
      undefined,
      { timeout: 5000 },
    );
  };
  const [originalWidth, originalHeight] = await win.evaluate((w) => w.getContentSize());
  await page.locator('.os-fit:enabled').waitFor({ state: 'attached' });
  for (const [width, height] of [
    [940, 520],
    [760, 520],
    [1100, 680],
  ]) {
    const [w] = await resize(width, height);
    await assertPageFits();
    const toggle = page.locator('.os-top [aria-expanded]');
    if (w < 900) {
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
      await page.locator('.os-rail:visible').waitFor();
      assert(
        await toggle.evaluate((button) => {
          const b = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
        }),
        'Drawer obscures the toggle',
      );
      await toggle.click();
      await page.locator('.os-rail').waitFor({ state: 'hidden' });
      await assertPageFits();
    }
  }
  await win.evaluate((w) => {
    for (const x of [1060, 850, 770, 911, 1015, 826, 980]) w.setContentSize(x, 560, false);
  });
  const [width, height] = await win.evaluate((w) => w.getContentSize());
  await page.waitForFunction(([x, y]) => innerWidth === x && innerHeight === y, [width, height]);
  await assertPageFits();
  await resize(originalWidth, originalHeight);
  await assertPageFits();
  console.log('Verified native Word page width, compact drawer and rapid resizes.');
}
