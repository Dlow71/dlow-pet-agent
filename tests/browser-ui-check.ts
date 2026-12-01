/** Built UI + real bundled runtime/Chromium. Native opener is verified separately. */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';
import { RuntimeClient } from './helpers/runtime-client.ts';

const directory = await mkdtemp(join(tmpdir(), 'dlow-browser-ui-'));
const project = join(directory, '中文 space');
await mkdir(project);
const document = join(project, 'page.html');
await writeFile(document, '<!doctype html><title>Loading</title><link rel="stylesheet" href="page.css"><button>Pause</button><script src="page.js"></script>');
await writeFile(join(project, 'page.css'), 'body{background:#cde9df}');
await writeFile(join(project, 'page.js'), 'document.title="Local HTML ready";document.querySelector("button").onclick=()=>{document.title="Paused"};');
const resources = resolve('apps/desktop/resources');
const runtime = new RuntimeClient(join(directory, 'sessions'), resources, () => { throw new Error('UI browser must not call agent tools'); });
const id = randomUUID();
const now = Date.now();
const website = createServer((_request,response)=>{response.setHeader('Content-Type','text/html');response.end('<!doctype html><title>Manual web page</title><h1>Website opened</h1>');});
await new Promise<void>(done=>website.listen(0,'127.0.0.1',done));
const websiteUrl = `http://127.0.0.1:${(website.address() as {port:number}).port}/`;
const state: any = {
  settings: { provider: {baseUrl:'https://example.test/v1',model:'fixture',hasApiKey:false},language:'en',petSize:160,reducedMotion:true,activeSkin:'dlow.white-bear',capabilities:{office:true,browser:true,local:true,computer:false} },
  sessions: [{id,title:'Browser links',createdAt:now,updatedAt:now,workspace:{id:randomUUID(),root:project,name:'Browser project',commands:false},messages:[{
    id:randomUUID(),role:'assistant',status:'committed',createdAt:now,
    text:`[Relative HTML](page.html) · [Absolute HTML](<${document.replaceAll('\\','/')}>) · [File URL](${pathToFileURL(document)}) · [Website](${websiteUrl}) · [Missing](missing.html) · [Unsafe](javascript:alert(1))`,
  }]}],
  activeSessionId:id,workspaces:[],reminders:[],runtime:{state:'ready'},run:null,assets:[],approvals:[],skills:[],
  account:{status:'signed_out',baseUrl:'https://example.test',display:{kind:'QUOTA',symbol:'',rate:1},subscriptions:[]},
};
const opened: any[] = [];
let shown = 0;
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method,args) => {
  if (method === 'get_snapshot') return state;
  if (method === 'get_transcript') return [];
  if (method === 'lease') return {};
  if (method === 'browser_preview') return runtime.request(method,args);
  if (method === 'browser_interact') return runtime.request('ui_browser_interact',args.input);
  if (method === 'show_browser') {shown++; return runtime.request('ui_browser_show',args);}
  if (method === 'open_chat_link') {
    assert.equal(args.sessionId,id);
    opened.push(args);
    if (args.href === 'missing.html') throw new Error('File not found. Check the generated file path.');
    if (args.external) return {kind:'external'}; // OS handoff fixture only.
    const prepared = await runtime.request('ui_browser_prepare');
    assert(prepared.pid > 1);
    return {kind:'browser',page:await runtime.request('ui_browser_navigate',{url:String(args.href).startsWith('http:')?args.href:pathToFileURL(document).href})};
  }
  throw new Error(`Unexpected UI method: ${method}`);
});
const metadata = JSON.parse(await readFile(join(resources,'browser-runtime.json'),'utf8'));
const browser = await chromium.launch({executablePath:join(resources,'browser-runtime',metadata.executable),headless:true});
try {
  const page = await browser.newPage({viewport:{width:1440,height:950}});
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(await service.open());
  const websiteLink=page.getByRole('link',{name:'Website',exact:true});
  // macOS Control-click is a native context-menu gesture, not a link click.
  const modifiers = process.platform === 'darwin' ? ['Meta'] as const : ['Control','Meta'] as const;
  for(const modifier of modifiers) {
    const count = opened.length;
    await websiteLink.click({modifiers:[modifier]});
    const deadline = Date.now() + 5000;
    while (opened.length === count && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(opened.length, count + 1, 'The modified click must reach the host');
    await page.getByText('Opening page…',{exact:true}).waitFor({state:'hidden'});
    assert.equal(await page.locator('.workbench-side-panel').count(),0,'Modified links must not open the side browser');
    assert.equal(opened.at(-1).external,true);
  }
  await page.getByRole('link',{name:'Relative HTML',exact:true}).click();
  await page.getByRole('application',{name:'Browser page',exact:true}).waitFor({timeout:30000});
  assert.equal((await runtime.request('browser_preview',{source:'user'})).title,'Local HTML ready');
  assert.equal(await runtime.request('browser_preview',{source:'assistant'}),null);
  assert.equal(shown,0,'Ordinary links never request an interactive popup window');
  const image=page.locator('.browser-interactive img');
  // The test document has one native button at the top left; input reaches the actual browser page.
  await image.click({position:{x:25,y:18}});
  await page.getByRole('img',{name:'Paused',exact:true}).waitFor();
  await page.getByRole('button',{name:'Open in system browser',exact:true}).click();
  await page.waitForFunction(() => !document.querySelector('.browser-address button')?.hasAttribute('disabled'));
  assert(opened.some(args=>args.external===true && String(args.href).startsWith('file:')));
  for (const name of ['Absolute HTML','File URL']) {
    await page.getByRole('link',{name,exact:true}).click();
    await page.getByText('Opening page…',{exact:true}).waitFor({state:'hidden'});
  }
  assert(opened.some(args=>String(args.href).startsWith('file:')),'Windows absolute links survive Markdown sanitization');
  await page.getByRole('textbox',{name:'Website or document address'}).fill('missing.html');
  await page.getByRole('button',{name:'Open browser window',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'File not found.'}).waitFor();
  await page.getByRole('textbox',{name:'Website or document address'}).fill(websiteUrl);
  await page.getByRole('button',{name:'Open browser window',exact:true}).click();
  await page.getByRole('img',{name:'Manual web page',exact:true}).waitFor();
  assert.equal((await runtime.request('browser_preview',{source:'user'})).url,websiteUrl);
  await page.getByRole('button',{name:'Assistant browser',exact:true}).click();
  await page.getByRole('heading',{name:'Your assistant’s browser',exact:true}).waitFor();
  assert.equal(await page.locator('.desktop-chat-markdown a').filter({hasText:'Unsafe'}).getAttribute('href'),null);
  assert.equal(runtime.tools.length,0);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,localHtml:true,relativeScript:true,markdownLinks:true,modifiedLinksExternalOnly:true,manualEntry:true,inlineClick:true,noPopupRequests:true,errorsVisible:true,agentBrowserIsolated:true,systemOpener:'fixture; native check required'}));
} finally {
  await browser.close();
  await service.close();
  await runtime.close();
  website.closeAllConnections();
  website.close();
  await rm(directory,{recursive:true,force:true});
}
