import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { ManagedBrowser } from '../packages/capabilities/src/browser.ts';

const browser = new ManagedBrowser(async () => ({ allowed: true }), {
  headless: true,
  resourceDir: resolve('apps/desktop/resources'),
});
try {
  let page = await browser.open(process.argv[2]);
  assert.doesNotMatch(String(page.text), /OK-\d{6}/);
  for (let i = 0; i < 5; i++) page = await browser.act('scroll', { pixels: 1150 });
  const control = (pattern: RegExp) => (page.controls as any[]).find((e) => pattern.test(e.label));
  const button = control(/核对第 72 条|Check row 72/);
  assert.ok(button?.visible, 'missing row 72');
  const footer = page.text;
  page = await browser.act('click', {
    ref: button.ref,
    waitFor: button.label.includes('核对') ? '核对完成' : 'Check complete',
  });
  assert.equal(page.evidence, 'observed');
  const file = await browser.download(control(/下载 CSV|Download CSV/).ref);
  console.log(JSON.stringify({ footer, receipt: page.text, csv: file.bytes.toString() }));
} finally {
  await browser.dispose();
}
