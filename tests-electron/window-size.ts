import assert from 'node:assert/strict';
import type { ElectronApplication, Page } from 'playwright-core';

async function windowSizer(app: ElectronApplication, page: Page) {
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
  const original = await win.evaluate((w) => w.getContentSize());
  return { win, resize, restore: () => resize(original[0], original[1]) };
}

export async function checkSlideWindow(app: ElectronApplication, page: Page) {
  const { resize, restore } = await windowSizer(app, page);
  const strip = page.locator('.os-canvas aside:has(> button[data-slide-id])');
  const slides = strip.locator('button[data-slide-id]');
  const selected = slides.nth(9);
  await resize(1280, 820);
  await selected.click();
  await strip.locator('button[aria-current=page]').filter({ hasText: '10' }).waitFor();
  // Put slide ten near the bottom and then remove more than a slide of height.
  await selected.evaluate((item) => {
    const list = item.parentElement!;
    list.scrollTop +=
      item.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom + 28;
  });
  await resize(760, 570);
  const fits = () =>
    selected.evaluate((item) => {
      const list = item.parentElement!.getBoundingClientRect(),
        tile = item.getBoundingClientRect();
      return (
        item.getAttribute('aria-current') === 'page' &&
        tile.height > 40 &&
        tile.top >= list.top - 1 &&
        tile.bottom <= list.bottom + 1
      );
    });
  assert(await fits(), 'Active thumbnail clipped after shrinking the window');
  await resize(1100, 730);
  await strip.evaluate((list) => {
    list.scrollTop = 0;
  });
  await resize(760, 570);
  assert.equal(await strip.evaluate((list) => list.scrollTop), 0);
  assert.equal(await selected.getAttribute('aria-current'), 'page');
  await slides.first().click();
  await restore();
  console.log(
    'Verified the current slide stays visible on resize without overriding manual thumbnail scrolling.',
  );
}

export async function checkOfficeWindow(app: ElectronApplication, page: Page) {
  const { win, resize, restore } = await windowSizer(app, page);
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
      await assertPageFits();
      await page.waitForFunction(
        () => {
          const pane = document.querySelector('.os-rail')!.getBoundingClientRect();
          const left = document.querySelector('.os-canvas')!.getBoundingClientRect();
          const button = document.querySelector('.os-fit')!.getBoundingClientRect();
          return left.right <= pane.left + 1 && button.right <= left.right + 1;
        },
        undefined,
        { timeout: 5000 },
      );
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
  await restore();
  await assertPageFits();
  console.log('Verified native Word page width, compact drawer and rapid resizes.');
}
