import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { ManagedBrowser } from './browser.ts';

let submitted = '';
let writesAllowed = false;
let browserPid = 0;
const server = createServer(async (request, response) => {
  if (request.url === '/save') {
    let body = '';
    for await (const data of request) body += data;
    submitted = body;
    response.end('saved');
    return;
  }
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(
    '<!doctype html><title>Browser fixture</title><label>Name<input name="name" placeholder="Name"></label><button id="save">Save</button><div id="status">Ready</div><script>document.querySelector("#save").onclick=async()=>{await fetch("/save",{method:"POST",body:document.querySelector("input").value});document.querySelector("#status").textContent="Saved";};</script>',
  );
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = new ManagedBrowser(
  async (name, args) => {
    if (name === 'register_browser_process') {
      browserPid = Number(args.pid);
      return { registered: true };
    }
    if (name === 'request_approval' && args.access !== 'read' && !writesAllowed)
      throw new Error('Permission denied');
    return { allowed: true };
  },
  { headless: true, resourceDir: resolve('apps/desktop/src-tauri/resources') },
);
try {
  assert.equal(await browser.preview(), null);
  assert.equal(browserPid, 0, 'Preview must not start a browser');
  let page = await browser.open(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  assert.equal(page.title, 'Browser fixture');
  assert(browserPid > 1);
  const initial = (page.controls as Record<string, unknown>[]).find(
    (control) => control.label === 'Name',
  )!.ref;
  await assert.rejects(
    browser.act('fill', { ref: initial, text: 'Should not write' }),
    /Permission denied/,
  );
  assert.equal(submitted, '');
  writesAllowed = true;
  page = await browser.act('fill', { ref: initial, text: 'Dlow test' });
  await assert.rejects(browser.act('click', { ref: initial }), /stale/);
  const button = (page.controls as Record<string, unknown>[]).find(
    (control) => control.label === 'Save',
  )!.ref;
  await browser.act('click', { ref: button });
  // Clicking dispatches the form's async fetch; inspect until its observable completion.
  const deadline = Date.now() + 5000;
  do {
    page = await browser.inspect();
    if (String(page.text).includes('Saved')) break;
    if (Date.now() > deadline) throw new Error('The form did not show its saved receipt');
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (true);
  assert.equal(submitted, 'Dlow test');
  assert.match(String(page.text), /Saved/);
  const png = await browser.screenshot();
  assert.deepEqual([...png.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const pidBeforePreview = browserPid;
  const preview = await browser.preview();
  assert.equal(preview?.title, 'Browser fixture');
  assert.equal(preview?.url, page.url);
  assert.deepEqual([...Buffer.from(preview!.image, 'base64').slice(0, 3)], [255, 216, 255]);
  assert.equal(browserPid, pidBeforePreview, 'Preview must reuse the controlled browser');
} finally {
  await browser.dispose();
  server.closeAllConnections();
  server.close();
}
assert.equal(await browser.preview(), null);
let alive = true;
try {
  process.kill(browserPid, 0);
} catch {
  alive = false;
}
assert.equal(alive, false);
console.log(
  JSON.stringify({
    passed: true,
    bundledBrowser: true,
    forms: true,
    denial: true,
    staleRefs: true,
    screenshot: true,
    processExited: true,
  }),
);
