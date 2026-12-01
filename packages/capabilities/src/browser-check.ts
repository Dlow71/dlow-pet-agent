import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve, join } from 'node:path';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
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
  const directory = await mkdtemp(join(tmpdir(), 'dlow-user-browser-'));
  const userBrowser = new ManagedBrowser(async () => { throw new Error('Manual browsing must not request agent permissions'); }, {
    headless:true, resourceDir:resolve('apps/desktop/src-tauri/resources'), registerProcess:async () => {},
  });
  let userPid = 0;
  try {
    await writeFile(join(directory,'中文 page.html'), '<!doctype html><title>Loading</title><script src="local.js" defer></script><button>Pause</button>');
    await writeFile(join(directory,'local.js'), 'document.title="Local script ready";document.querySelector("button").onclick=()=>{document.title="Paused"};');
    const [first, second] = await Promise.all([userBrowser.prepareForUser(),userBrowser.prepareForUser()]);
    assert.equal(first.pid,second.pid,'Concurrent UI requests reuse one browser');
    userPid=first.pid;
    await userBrowser.navigateForUser(pathToFileURL(join(directory,'中文 page.html')).href);
    assert.equal((await userBrowser.preview())?.title,'Local script ready');
    // Real page interaction, observed through the public preview result.
    await userBrowser.interactForUser({action:'resize',width:640,height:480});
    await userBrowser.interactForUser({action:'click',x:30/640,y:18/480});
    assert.equal((await userBrowser.preview())?.title,'Paused');
    assert.equal((await browser.preview())?.title,'Browser fixture','Manual documents never replace the agent page');
    await assert.rejects(userBrowser.navigateForUser('javascript:alert(1)'),/website address/);
    await assert.rejects(browser.prepareForUser(),/belongs to the assistant/);
    await assert.rejects(browser.interactForUser({action:'click',x:0,y:0}),/belongs to the assistant/);
    await assert.rejects(userBrowser.interactForUser({action:'click',x:2,y:0}),/coordinates/);
    await userBrowser.navigateForUser(`http://127.0.0.1:${(server.address() as {port:number}).port}`);
    await userBrowser.interactForUser({action:'click',x:140/640,y:18/480});
    await userBrowser.interactForUser({action:'text',text:'Inline 中文 input'});
    await userBrowser.interactForUser({action:'key',key:'Tab'});
    await userBrowser.interactForUser({action:'key',key:'Enter'});
    for(let attempt=0;attempt<30 && submitted!=='Inline 中文 input';attempt++) await new Promise(done=>setTimeout(done,50));
    assert.equal(submitted,'Inline 中文 input','Manual inline input reaches the real page');
  } finally {
    await userBrowser.dispose();
    await rm(directory,{recursive:true,force:true});
  }
  assert.throws(()=>process.kill(userPid,0),'The manual browser process exits on disposal');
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
