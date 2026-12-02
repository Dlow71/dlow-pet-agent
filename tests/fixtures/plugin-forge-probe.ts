import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Host } from '../../apps/desktop/electron/host';
import { Credentials } from '../../apps/desktop/electron/credentials';

const root = mkdtempSync(join(tmpdir(), 'dlow-forge-')), data = join(root, 'data'), project = join(root, 'project'); mkdirSync(project);
const code = `export default pi=>{pi.registerCommand('double-number',{description:'Double a number / 数字翻倍',handler:async(args,ctx)=>ctx.ui.notify('实际结果 / Actual result: '+Number(args)*2)});pi.registerTool({name:'real_forge_tool',label:'Double / 翻倍',description:'Compute a real doubled number',parameters:{type:'object',required:['n'],properties:{n:{type:'number'}}},execute:async(_,args)=>{const value=Number(args.n)*2;return {content:[{type:'text',text:'COMPUTED_VALUE='+value}],details:{computed:value}}}})};`;
const manifest = (name: string) => ({ name, version: '1.0.0', type: 'module', keywords: ['pi-package'], pi: { extensions: ['./index.js'] } });
let scenario = 'forge', slug = 'denied-plugin', target = '', calls = 0;
const bodies: any[] = [], reloads: any[] = [];
const server = createServer(async (req, res) => {
  try {
    let bytes = ''; for await (const chunk of req) bytes += chunk;
    const body = JSON.parse(bytes); bodies.push(body); calls++;
    const results = body.messages.filter((m: any) => m.role === 'tool');
    let delta: any = { role: 'assistant', content: 'Installation outcome is reported by the actual tool receipt.' };
    let name: string | undefined, args: any;
    if (scenario === 'forge') {
      const directory = join(project, '.dlow-forged-plugins', slug);
      const steps = [
        ['write', { path: join(directory, 'package.json'), content: JSON.stringify(manifest(slug)) }],
        ['write', { path: join(directory, 'index.js'), content: code }],
        ['write', { path: join(directory, 'CHANGELOG.md'), content: '# 1.0.0\n数字翻倍 / Double numbers' }],
        [process.platform === 'win32' ? 'powershell' : 'bash', { command: process.platform === 'win32' ? `node --check '${join(directory, 'index.js').replaceAll("'", "''")}'` : `node --check '${join(directory, 'index.js')}'` }],
        ['install_forged_plugin', { directory }],
      ];
      if (results.length < steps.length) [name, args] = steps[results.length] as [string, any];
    } else if (scenario === 'tool' && !results.length) { name = 'real_forge_tool'; args = { n: 21 }; }
    else if (scenario === 'path' && !results.length) { name = 'install_forged_plugin'; args = { directory: target }; }
    if (name) delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'forge-step-' + results.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: name ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  } catch (error) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ message: String(error) })); }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const secrets = new Map<string, string>();
const host = new Host(data, resolve(process.argv[2] ?? 'apps/desktop/resources'), 'test', { choose: async () => [project], openPath: async () => {}, savePath: async () => null, dispatch: async () => {} }, new Credentials(data, { read: async k => secrets.get(k) ?? null, save: async (k, v) => { secrets.set(k, v); }, remove: async k => { secrets.delete(k); } }));
const request = host.runtime.request.bind(host.runtime);
let holdReload = false, releaseReload: (() => void) | undefined;
host.runtime.request = async (name, params, timeout) => {
  if (name === 'reload_resources') {
    reloads.push({ busy: host.mainBusy(), at: Date.now() });
    if (holdReload) await new Promise<void>(resolve => { releaseReload = resolve; });
  }
  return request(name, params, timeout);
};
const until = async (fn: () => boolean) => { const end = Date.now() + 20000; while (!fn()) { if (Date.now() > end) throw Error('Forge timeout: ' + JSON.stringify({ run: host.run, approvals: host.snapshot().approvals, diagnostics: host.snapshot().extensionUi?.diagnostics })); await new Promise(r => setTimeout(r, 10)); } };
const start = async (message: string) => {
  await host.command('create_session'); const sessionId = host.snapshot().activeSessionId;
  await host.command('choose_workspace', { sessionId });
  await host.command('send_message', { sessionId, requestId: randomUUID(), message }); return sessionId;
};
const finish = async () => { await until(() => !host.busy()); assert.equal(host.run?.status, 'completed', host.run?.error); };
const folder = (path: string, name: string) => { mkdirSync(path, { recursive: true }); writeFileSync(join(path, 'package.json'), JSON.stringify(manifest(name))); writeFileSync(join(path, 'index.js'), code); };
try {
  await host.command('save_settings', { settings: { ...host.snapshot().settings, accessMode: 'full', provider: { ...host.snapshot().settings.provider, baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, model: 'fixture' }, capabilities: { local: true, subagents: false, office: false, browser: false, computer: false, canvas: false } }, apiKey: 'FORGE_HOST_PRIVATE_KEY' });
  await host.command('set_access_mode', { mode: 'full', confirmed: true });
  await host.command('marketplace', { action: 'install', source: 'curated:dlow-plugin-forge', confirmed: true });
  assert(host.snapshot().runtimeCommands?.some(c => c.name === 'forge-plugin'));
  const before = readdirSync(host.marketplace.packagesDir), cacheBefore = readdirSync(host.marketplace.cacheDir);
  await start('/forge-plugin create a bilingual doubling plugin'); await until(() => !!host.snapshot().approvals.length);
  let approval = host.snapshot().approvals[0]; assert.equal(approval.capability, 'plugins'); assert(approval.once); assert.equal(host.settings.get().accessMode, 'full');
  assert.equal(approval.plugin?.name, slug); assert(approval.plugin?.files.includes('index.js')); assert(approval.plugin?.preview.includes('double-number')); assert.equal(approval.plugin?.compatibility, 'desktop-full');
  await host.command('resolve_approval', { id: approval.id, allow: false }); await finish();
  assert.deepEqual(readdirSync(host.marketplace.packagesDir), before); assert.deepEqual(readdirSync(host.marketplace.cacheDir), cacheBefore); assert(!host.marketplace.installed().some(p => p.name === slug));
  assert(existsSync(join(project, '.dlow-forged-plugins', slug, 'index.js')));
  slug = 'approved-plugin'; const approvedSession = await start('/forge-plugin create and install a number plugin'); await until(() => !!host.snapshot().approvals.length);
  approval = host.snapshot().approvals[0]; const reloadBefore = reloads.length;
  holdReload = true;
  await host.command('resolve_approval', { id: approval.id, allow: true });
  await until(() => !!releaseReload);
  assert(host.busy()); assert(!host.mainBusy());
  await assert.rejects(host.command('send_message', { sessionId: approvedSession, requestId: randomUUID(), message: 'Must wait for reload' }), /resources are reloading/);
  holdReload = false; releaseReload!(); await finish();
  assert.equal(reloads.length, reloadBefore + 1); assert(reloads.every(r => !r.busy));
  assert(host.marketplace.installed().some(p => p.name === slug)); assert(host.snapshot().runtimeCommands?.some(c => c.name === 'double-number'));
  const callBefore = calls;
  await host.command('send_message', { sessionId: approvedSession, requestId: randomUUID(), message: '/double-number 7' }); await finish();
  assert.equal(calls, callBefore); assert(host.snapshot().extensionUi?.notifications.some(n => n.message === '实际结果 / Actual result: 14'));
  scenario = 'tool'; const toolSession = await start('Run the newly installed tool'); await finish();
  assert(readFileSync(join(data, 'sessions', toolSession + '.jsonl'), 'utf8').includes('COMPUTED_VALUE=42'));
  scenario = 'forge'; slug = 'tampered-plugin'; await start('/forge-plugin generate a plugin for review'); await until(() => !!host.snapshot().approvals.length);
  approval = host.snapshot().approvals[0]; writeFileSync(join(project, '.dlow-forged-plugins', slug, 'index.js'), code + '\n// changed after review');
  await host.command('resolve_approval', { id: approval.id, allow: true }); await finish();
  assert(!host.marketplace.installed().some(p => p.name === slug)); assert(bodies.some(b => JSON.stringify(b).includes('checksum mismatch')));
  const outside = join(root, 'outside'); folder(outside, 'outside-plugin');
  const escape = join(project, 'escape'); symlinkSync(outside, escape, process.platform === 'win32' ? 'junction' : 'dir');
  for (const directory of [outside, escape, join(data, 'pi-agent')]) {
    scenario = 'path'; target = directory; await start('Attempt out-of-scope plugin'); await finish(); assert.equal(host.snapshot().approvals.length, 0);
  }
  for (const [name, mutate] of [
    ['scripts', (p: string) => writeFileSync(join(p, 'package.json'), JSON.stringify({ ...manifest('bad-scripts'), scripts: { postinstall: 'echo forbidden' } }))],
    ['deps', (p: string) => writeFileSync(join(p, 'package.json'), JSON.stringify({ ...manifest('bad-deps'), dependencies: { uninstalled: '^1.0.0' } }))],
    ['config', (p: string) => writeFileSync(join(p, '.npmrc'), 'registry=https://example.test')],
    ['native', (p: string) => writeFileSync(join(p, 'evil.node'), 'native')],
    ['links', (p: string) => symlinkSync(outside, join(p, 'nested'), process.platform === 'win32' ? 'junction' : 'dir')],
    ['modules', (p: string) => mkdirSync(join(p, 'node_modules'))],
  ] as [string, (path: string) => void][]) { const path = join(project, 'bad-' + name); folder(path, 'bad-' + name); mutate(path); assert.throws(() => host.marketplace.inspectFolder(path)); }
  assert(!readdirSync(host.marketplace.packagesDir).some(p => p.startsWith('.stage-')));
  assert(!JSON.stringify(bodies).includes('FORGE_HOST_PRIVATE_KEY'));
  console.log('Forge verified: real writes and syntax check, mandatory full-mode approval, denial without residue, SHA pin, path guards, automatic idle reload, next-turn command and actual tool output');
} finally { await host.close(); server.closeAllConnections(); server.close(); await new Promise(r => setTimeout(r, 100)); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
