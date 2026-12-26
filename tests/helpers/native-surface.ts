import assert from 'node:assert/strict';
import { build } from 'esbuild';
import type { Page } from 'playwright-core';

export async function checkNativeSurface(page: Page) {
  const script = await build({
    entryPoints: ['apps/desktop/src/components/native-surface.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'surface',
    write: false,
  });
  await page.setContent('<div style="height:300px;width:200px"></div>');
  await page.addScriptTag({ content: script.outputFiles[0].text });
  const { widths, covered, restored, cleanup, afterCleanup } = await page.evaluate(async () => {
    const { followNativeSurface } = (window as any)
      .surface as typeof import('../../apps/desktop/src/components/native-surface');
    const view = document.querySelector('div')!;
    const sizes: (number | null)[] = [];
    let release!: () => void;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stop = followNativeSurface(
      view,
      async ({ bounds }) => {
        sizes.push(bounds?.width ?? null);
        if (sizes.length === 1) await slow;
      },
      false,
    );
    const paint = () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    for (const width of [214, 402, 280, 600, 370, 510]) {
      view.style.width = width + 'px';
      await paint();
    }
    const widths = sizes.slice();
    release();
    const covered = [],
      restored = [];
    for (const type of ['dialog', 'session-sidebar-backdrop', 'modal-backdrop']) {
      const overlay = document.createElement('div');
      overlay.className = type;
      if (type === 'dialog') {
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
      }
      document.body.append(overlay);
      await paint();
      covered.push(sizes.at(-1));
      overlay.remove();
      await paint();
      restored.push(sizes.at(-1));
    }
    stop();
    const cleanup = sizes.slice();
    view.style.width = '340px';
    await paint();
    return { widths, covered, restored, cleanup, afterCleanup: sizes };
  });
  assert.deepEqual(widths, [200, 214, 402, 280, 600, 370, 510]);
  assert.deepEqual(covered, [null, null, null]);
  assert.deepEqual(restored, [510, 510, 510]);
  assert.equal(cleanup.at(-1), null);
  assert.deepEqual(afterCleanup, cleanup);
}
