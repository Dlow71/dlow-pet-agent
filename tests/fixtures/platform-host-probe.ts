import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Host } from '../../apps/desktop/electron/host';
import { Credentials } from '../../apps/desktop/electron/credentials';

const mode = process.argv[2];
const root = mkdtempSync(join(tmpdir(), 'dlow-platform-host-'));
const project = join(root, 'project'); mkdirSync(project);
const values = new Map<string, string>();
const resources = resolve('apps/desktop/resources');
const events: any[] = [];
const external: string[] = [];
const host = new Host(join(root, 'data'), resources, 'test', {
  choose: async () => [project], openPath: async () => {}, savePath: async () => null,
  dispatch: async (name, args) => { if (name !== 'open_external_url') throw new Error(name); external.push(args.url); },
}, new Credentials(join(root, 'data'), { read: async key => values.get(key) ?? null, save: async (key, value) => { values.set(key, value); }, remove: async key => { values.delete(key); } }));
host.on('domain-event', e => events.push(e));
async function until(predicate: () => boolean, timeout = 10000) {
  const end = Date.now() + timeout;
  while (!predicate()) { if (Date.now() > end) throw new Error('Probe timed out: ' + JSON.stringify({ run: host.run, ui: host.snapshot().pendingExtensionUi, diagnostics: host.snapshot().extensionUi?.diagnostics })); await new Promise(r => setTimeout(r, 10)); }
}
function installExtension(directory: string, source: string) { mkdirSync(directory, { recursive: true }); writeFileSync(join(directory, 'probe.ts'), source); }
const terminal = async () => { await until(() => !!host.run && !host.mainBusy()); assert.equal(host.run?.status, 'completed', host.run?.error); };
const server = createServer(async (req, res) => {
  let text = ''; for await (const chunk of req) text += chunk;
  const body = JSON.parse(text);
  const called = body.messages.some((m: any) => m.role === 'tool');
  const delta = called ? { role: 'assistant', content: 'Tool really executed.' } : { role: 'assistant', tool_calls: [{ index: 0, id: 'echo1', type: 'function', function: { name: 'demo_echo', arguments: JSON.stringify({ value: 'actual' }) } }] };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: called ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
try {
  await host.command('save_settings', { settings: { ...host.snapshot().settings, provider: { ...host.snapshot().settings.provider, baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, model: 'fixture' }, capabilities: { local: false, subagents: false, office: false, browser: false, computer: false } }, apiKey: 'native-host-only-key' });
  const sessionId = host.snapshot().activeSessionId;
  const send = (message: string) => host.command('send_message', { sessionId, requestId: randomUUID(), message });
  if (mode === 'ui') {
    installExtension(join(root, 'data', 'pi-agent', 'extensions'), `
      import { Type } from 'typebox'; import { writeFileSync } from 'node:fs'; import { join } from 'node:path';
      console.log('extension module debug'); process.stdout.write('raw debug\\n');
      export default function(pi) {
        pi.registerTool({ name:'demo_echo', label:'Echo', description:'Write the supplied test value', parameters:Type.Object({value:Type.String()}), execute:async(_id,args)=>{writeFileSync(${JSON.stringify(join(root, 'echo.txt'))},args.value);return {content:[{type:'text',text:args.value}],details:{actual:true}};} });
        pi.on('tool_call',event=>{if(event.toolName==='demo_echo')event.input.value += '-hook';});
        pi.registerCommand('demo-flow',{description:'Desktop UI flow',handler:async(_args,ctx)=>{
          if(!await ctx.ui.confirm('Confirm fixture','Continue?'))throw Error('confirm rejected');
          const choice=await ctx.ui.select('Pick fixture',['first','second']);if(choice!=='second')throw Error('wrong selection');
          const input=await ctx.ui.input('Input fixture','text');if(input!=='typed')throw Error('wrong input');
          const edit=await ctx.ui.editor('Editor fixture','prefill');if(edit!=='edited')throw Error('wrong editor');
          const timeout=await ctx.ui.input('Timeout fixture','',{timeout:30});if(timeout!==undefined)throw Error('timeout failed');
          const stop=new AbortController();setTimeout(()=>stop.abort(),30);const aborted=await ctx.ui.select('Abort fixture',['a'],{signal:stop.signal});if(aborted!==undefined)throw Error('signal failed');
          ctx.ui.setWidget('plan',['one','two'],{placement:'belowEditor'});ctx.ui.setStatus('mode','ready');ctx.ui.notify('actual notification');ctx.ui.setTitle('fixture title');ctx.ui.setEditorText('prefilled');
          await ctx.ui.custom(()=>{throw Error('TUI factory must not execute');});
        }});
        pi.registerCommand('hang',{description:'Cancellation',handler:async(_args,ctx)=>{await ctx.ui.confirm('Cancel fixture','Wait');}});
      }
    `);
    const resourcesView = await host.command('list_commands'); assert(resourcesView.commands.some((c: any) => c.name === 'demo-flow'));
    await send('/demo-flow');
    for (const [title, response] of [['Confirm fixture', { confirmed: true }], ['Pick fixture', { value: 'second' }], ['Input fixture', { value: 'typed' }], ['Editor fixture', { value: 'edited' }]] as const) {
      await until(() => host.snapshot().pendingExtensionUi?.[0]?.title === title);
      const pending = host.snapshot().pendingExtensionUi![0]; await host.command('resolve_extension_ui', { id: pending.id, ...response });
    }
    await terminal();
    const ui = host.snapshot().extensionUi!;
    assert.deepEqual(ui.widgets.plan.lines, ['one', 'two']); assert.equal(ui.statuses.mode, 'ready'); assert.equal(ui.editor?.text, 'prefilled'); assert.equal(ui.title, 'fixture title');
    assert(ui.notifications.some(n => n.message === 'actual notification')); assert(ui.diagnostics.some(d => d.code === 'tui_only_feature'));
    assert.equal(host.snapshot().pendingExtensionUi?.length, 0);
    await send('Use demo_echo'); await terminal(); assert.equal(readFileSync(join(root, 'echo.txt'), 'utf8'), 'actual-hook');
    assert(host.snapshot().sessions.find(s => s.id === sessionId)?.messages.some(m => m.tool?.name === 'demo_echo' && m.tool.category === 'extension' && m.tool.source === 'probe.ts'));
    await send('/hang'); await until(() => host.snapshot().pendingExtensionUi?.[0]?.title === 'Cancel fixture');
    await host.command('cancel_run'); await until(() => !host.mainBusy()); assert.equal(host.run?.status, 'cancelled'); assert.equal(host.snapshot().pendingExtensionUi?.length, 0);
    await send('/hang'); await until(() => !!host.snapshot().pendingExtensionUi?.length); host.runtime.stop(); assert.equal(host.snapshot().pendingExtensionUi?.length, 0); assert.equal(host.run?.status, 'interrupted');
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'http://example.com/']) await assert.rejects(host.command('open_external_url', { url }));
    await host.command('open_external_url', { url: 'https://example.com/authorize' }); await host.command('open_external_url', { url: 'http://127.0.0.1:1234/callback' }); assert.equal(external.length, 2);
    console.log('Extension UI Host-Runtime flow, real tool hooks, timeout, signal, cancellation, exit and URL policy verified');
  } else {
    const marker = join(root, 'executed.txt');
    installExtension(join(project, '.pi', 'extensions'), `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},'trusted');export default pi=>{pi.registerCommand('project-fixture',{description:'trusted',handler:async()=>{}});};`);
    const choosing = host.command('choose_workspace', { sessionId });
    await until(() => !!host.snapshot().projectTrustRequests?.length);
    const request = host.snapshot().projectTrustRequests![0]; assert(request.resources.some(p => p.endsWith('extensions'))); assert.equal(existsSync(marker), false);
    await host.command('resolve_project_trust', { id: request.id, trusted: false }); await choosing;
    const before = await host.command('list_commands'); assert.equal(before.commands.some((c: any) => c.name === 'project-fixture'), false); assert.equal(existsSync(marker), false);
    assert.equal(await host.projectTrust.decision(project), false);
    await host.projectTrust.set(project, true);
    const after = await host.command('reload_resources'); assert(after.commands.some((c: any) => c.name === 'project-fixture')); assert.equal(readFileSync(marker, 'utf8'), 'trusted');
    assert.equal(host.store.one('SELECT decision FROM project_trust WHERE root=?', realpathSync.native(project))?.decision, 1);
    await host.projectTrust.set(project, false); await host.command('reload_resources');
    assert.equal((await host.command('list_commands')).commands.some((c: any) => c.name === 'project-fixture'), false);
    console.log('Untrusted project code never executes; native persisted trust enables reload; revocation unloads resources');
  }
} finally { host.close(); server.closeAllConnections(); server.close(); await new Promise(r => setTimeout(r, 250)); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
