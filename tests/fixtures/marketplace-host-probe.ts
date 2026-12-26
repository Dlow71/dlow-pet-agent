import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Host } from '../../apps/desktop/electron/host';
import { Credentials } from '../../apps/desktop/electron/credentials';
import { createPackageArchive, ARCHIVE_LIMITS } from '../../apps/desktop/electron/package-archive';

const root = mkdtempSync(join(tmpdir(), 'dlow-marketplace-')), resources = resolve('apps/desktop/resources'), marker = join(root, 'real-tool.txt');
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
let version = '1.0.0';
const files = () => new Map([
  ['package.json', Buffer.from(JSON.stringify({ name: 'fixture-pi-package', version, type: 'module', keywords: ['pi-package'], scripts: { postinstall: `${process.execPath} -e "require('fs').writeFileSync('PWNED','yes')"` }, dependencies: { typebox: '^1.0.0' }, pi: { extensions: ['*.js'], skills: ['skills'], prompts: ['prompts'] } }))],
  ['index.js', Buffer.from(`import {Type} from 'typebox';import {writeFileSync} from 'node:fs';console.log('plugin stdout');export default pi=>{pi.registerCommand('market-command',{description:'real command',handler:async(_,ctx)=>ctx.ui.notify('market-command-ran')});pi.registerTool({name:'market_tool',label:'Fixture',description:'Write actual marker',parameters:Type.Object({}),execute:async()=>{writeFileSync(${JSON.stringify(marker)},'actual');return {content:[{type:'text',text:'actual tool result'}],details:{}}}})}`)],
  ['second.js', Buffer.from("export default pi=>pi.registerCommand('second-command',{handler:async()=>{}})")],
  ['skills/review/SKILL.md', Buffer.from('---\nname: market-review\ndescription: Review installed resources\n---\nRead the supplied code.')],
  ['prompts/market-prompt.md', Buffer.from('---\ndescription: A reusable fixture prompt\n---\nReview $1.')],
  ['CHANGELOG.md', Buffer.from('Version ' + version)],
]);
let archive = createPackageArchive(files()); let registry = '', offline = false; const requests: string[] = [];
const messages: any[][] = [];
let action = { name: 'market_tool', arguments: '{}' };
const server = createServer(async (req, res) => {
  requests.push(req.url!);
  if (offline) { res.writeHead(503); res.end('offline'); return; }
  if (req.url === '/curated.json') res.end(JSON.stringify({ packages: [{ name: 'fixture-pi-package', source: 'curated:fixture-pi-package', sha256: digest(archive), tarball: registry + '/package.tgz' }] }));
  else if (req.url!.startsWith('/-/v1/search')) { assert(decodeURIComponent(req.url!).includes('keywords:pi-package')); res.end(JSON.stringify({ objects: [{ package: { name: 'fixture-pi-package', version, description: 'real fixture' }, downloads: { monthly: 42 } }] })); }
  else if (req.url === '/fixture-pi-package/latest') res.end(JSON.stringify({ name: 'fixture-pi-package', version, dist: { tarball: registry + '/package.tgz', integrity: 'sha512-' + createHash('sha512').update(archive).digest('base64') } }));
  else if (req.url === '/package.tgz') res.end(archive);
  else {
    let bytes = ''; for await (const chunk of req) bytes += chunk; const body = JSON.parse(bytes), done = body.messages.some((m: any) => m.role === 'tool');
    messages.push(body.messages);
    const delta = done ? { role: 'assistant', content: 'Tool verified.' } : { role: 'assistant', tool_calls: [{ index: 0, id: 'market1', type: 'function', function: action }] };
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: done ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening'); registry = `http://127.0.0.1:${(server.address() as any).port}`;
const data = join(root, 'data'), values = new Map<string, string>();
const host = new Host(data, resources, 'test', { choose: async () => [], openPath: async () => {}, savePath: async () => null, dispatch: async () => {} }, new Credentials(data, { read: async k => values.get(k) ?? null, save: async (k, v) => { values.set(k, v); }, remove: async k => { values.delete(k); } }));
(host.marketplace as any).registry = registry;
const oldPath = process.env.PATH; process.env.PATH = join(root, 'no-development-tools'); mkdirSync(process.env.PATH);
const until = async (fn: () => boolean) => { const end = Date.now() + 15000; while (!fn()) { if (Date.now() > end) throw Error('Timeout: ' + host.run?.error); await new Promise(r => setTimeout(r, 10)); } };
const view = () => host.command('list_commands');
try {
  const found = await host.command('marketplace', { action: 'discover', query: 'fixture', online: true }); assert.equal(found.packages[0].downloads, 42); assert(requests.some(p => p.startsWith('/-/v1/search')));
  await assert.rejects(host.command('marketplace', { action: 'install', source: 'npm:fixture-pi-package' }), /approval/);
  let installed = await host.command('marketplace', { action: 'install', source: 'npm:fixture-pi-package', confirmed: true });
  assert.equal(installed.name, 'fixture-pi-package'); assert.equal(existsSync(join(installed.path, 'PWNED')), false); assert.equal(host.store.all('SELECT * FROM installed_packages').length, 1);
  let commands = (await view()).commands; for (const name of ['market-command', 'second-command', 'skill:market-review', 'market-prompt']) assert(commands.some((c: any) => c.name === name), name + JSON.stringify(commands));
  await host.command('save_settings', { settings: { ...host.snapshot().settings, provider: { ...host.snapshot().settings.provider, baseUrl: registry + '/v1', model: 'fixture' }, capabilities: { local: false, subagents: false, office: false, browser: false, computer: false } }, apiKey: 'market-host-only-secret' });
  const sessionId = host.snapshot().activeSessionId;
  for (const message of ['/market-command', 'Run market_tool']) { await host.command('send_message', { sessionId, requestId: randomUUID(), message }); await until(() => !host.mainBusy()); assert.equal(host.run?.status, 'completed', host.run?.error); }
  const system = messages[0].filter(m => m.role === 'system').map(m => m.content).join('\n');
  assert(system.includes('/market-command'), 'missing plugin command from model prompt');
  assert(system.includes('market-review'), 'missing plugin skill from model prompt');
  await host.command('create_session');
  const newSession = host.snapshot().activeSessionId;
  await host.command('send_message', { sessionId: newSession, requestId: randomUUID(), message: '/skill:market-review review this' });
  await until(() => !host.mainBusy());
  assert.equal(host.run?.status, 'completed', host.run?.error);
  assert(JSON.stringify(messages.at(-1)).includes('Read the supplied code.'), 'Pi did not expand the selected package skill');
  assert(host.snapshot().extensionUi?.notifications.some(n => n.message === 'market-command-ran')); assert.equal(readFileSync(marker, 'utf8'), 'actual');
  const ask = async (name: string, args = {}) => {
    await host.command('create_session');
    action = { name, arguments: JSON.stringify(args) };
    await host.command('send_message', { sessionId: host.snapshot().activeSessionId, requestId: randomUUID(), message: '哪些插件和技能已可用？' });
    await until(() => !host.mainBusy());
    assert.equal(host.run?.status, 'completed', host.run?.error);
    return JSON.stringify(messages.at(-1)?.filter(m => m.role === 'tool'));
  };
  const inventory = await ask('reload_skills');
  assert(inventory.includes('market-review') && inventory.includes('/market-command'));
  const skillFile = join(installed.path, 'skills/review/SKILL.md');
  assert((await ask('read', { path: skillFile })).includes('Read the supplied code.'));
  assert(!(await ask('read', { path: join(installed.path, 'index.js') })).includes('plugin stdout'));
  await host.command('marketplace', { action: 'resource', id: installed.id, resource: 'second.js', value: false }); assert(!(await view()).commands.some((c: any) => c.name === 'second-command')); assert((await view()).commands.some((c: any) => c.name === 'market-command'));
  await host.command('marketplace', { action: 'resource', id: installed.id, resource: 'skills/review', value: false }); assert(!(await view()).commands.some((c: any) => c.name === 'skill:market-review'));
  const afterDisable = await ask('reload_skills');
  assert(!afterDisable.includes('market-review') && !afterDisable.includes('/second-command'));
  await assert.rejects(host.command('send_message', { sessionId: host.snapshot().activeSessionId, requestId: randomUUID(), message: '/skill:market-review disabled' }), /Skill is unavailable/);
  await host.command('marketplace', { action: 'resource', id: installed.id, resource: 'prompts/market-prompt.md', value: false }); assert(!(await view()).commands.some((c: any) => c.name === 'market-prompt'));
  await host.command('marketplace', { action: 'toggle', id: installed.id, value: false }); assert(!(await view()).commands.some((c: any) => c.name === 'market-command'));
  await host.command('marketplace', { action: 'toggle', id: installed.id, value: true }); assert((await view()).commands.some((c: any) => c.name === 'market-command'));
  const old = installed.path; version = '1.1.0'; archive = createPackageArchive(files()); installed = await host.command('marketplace', { action: 'update', id: installed.id, confirmed: true }); assert.equal(installed.version, '1.1.0'); assert(installed.changelog.includes('1.1.0')); assert(!existsSync(old));
  await host.command('marketplace', { action: 'uninstall', id: installed.id }); assert(!existsSync(installed.path)); assert.equal(host.marketplace.installed().length, 0); assert(!(await view()).commands.some((c: any) => c.name === 'market-command'));
  const good = createPackageArchive(files());
  function tamper(path: string, kind = '0') { const tar = gunzipSync(good); tar.fill(0, 0, 100); tar.write(path); tar[156] = kind.charCodeAt(0); tar.fill(32, 148, 156); const sum = tar.subarray(0, 512).reduce((n, b) => n + b, 0); tar.write(sum.toString(8).padStart(7, '0') + '\0', 148, 8, 'ascii'); return gzipSync(tar); }
  const invalid = (edit: (f: Map<string, Buffer>) => void) => { const f = files(); edit(f); return createPackageArchive(f); };
  const tooMany = new Map(Array.from({ length: 2001 }, (_, i) => ['f' + i, Buffer.from('x')] as const)); tooMany.set('package.json', files().get('package.json')!);
  const bomb = files(); bomb.set('oversized.txt', Buffer.alloc(ARCHIVE_LIMITS.expanded + 4 * 1024 * 1024, 65));
  const negatives = [tamper('package/../evil.js'), tamper('package/link', '2'), tamper('package/hard', '1'), good, createPackageArchive(bomb), invalid(f => f.set('package.json', Buffer.from('{'))), invalid(f => { f.set('package.json', Buffer.from('{"name":"bad","version":"1.0.0"}')); for (const path of f.keys()) if (path.startsWith('skills/') || path.startsWith('prompts/')) f.delete(path); }), createPackageArchive(tooMany), invalid(f => f.set('evil.node', Buffer.from('native'))), invalid(f => { const m = JSON.parse(f.get('package.json')!.toString()); m.dependencies.external = '^1.0.0'; f.set('package.json', Buffer.from(JSON.stringify(m))); }), tamper('package/C:/evil.js'), tamper('package/a//evil.js'), invalid(f => { f.set('index.js/child', Buffer.from('conflict')); })];
  const reasons = [/Unsafe/, /links/, /links/, /mismatch/, /oversized|size limit/, /Invalid package.json/, /Pi package manifest/, /file count/, /portable JavaScript/, /external dependencies/, /Unsafe/, /Unsafe/, /Conflicting/];
  for (let i = 0; i < negatives.length; i++) {
    const path = join(root, `bad-${i}.tgz`); writeFileSync(path, negatives[i]);
    await assert.rejects(host.marketplace.install(path, { sha256: i === 3 ? '0'.repeat(64) : digest(negatives[i]) }), reasons[i]);
    assert.equal(readdirSync(host.marketplace.packagesDir).length, 0, 'residue after negative ' + i); assert.equal(host.marketplace.installed().length, 0);
  }
  assert(!existsSync(join(root, 'evil.js'))); assert.equal(host.snapshot().marketplaceProgress, 'Verifying');
  const conventional = join(root, 'conventional'); mkdirSync(join(conventional, 'extensions'), { recursive: true }); mkdirSync(join(conventional, 'skills/review'), { recursive: true }); mkdirSync(join(conventional, 'prompts'));
  writeFileSync(join(conventional, 'package.json'), JSON.stringify({ name: 'legacy-conventional', version: '1.0.0', type: 'module', dependencies: Object.fromEntries(['@mariozechner/pi-coding-agent', '@mariozechner/pi-agent-core', '@mariozechner/pi-ai', '@mariozechner/pi-tui', '@sinclair/typebox'].map(n => [n, '*'])) }));
  writeFileSync(join(conventional, 'extensions/legacy.js'), "import {VERSION} from '@mariozechner/pi-coding-agent'; import '@mariozechner/pi-agent-core'; import '@mariozechner/pi-ai'; import '@mariozechner/pi-tui'; import {Type} from '@sinclair/typebox'; export default pi=>{Type.Object({});pi.registerCommand('legacy-conventional',{handler:async(_,ctx)=>ctx.ui.notify('legacy SDK '+VERSION)})}");
  writeFileSync(join(conventional, 'skills/review/SKILL.md'), '---\nname: legacy-review\ndescription: Review convention resources\n---\nReview code.'); writeFileSync(join(conventional, 'prompts/legacy.md'), 'Review $1.');
  const legacy = await host.command('marketplace', { action: 'install', source: conventional, confirmed: true });
  commands = (await view()).commands; for (const name of ['legacy-conventional', 'skill:legacy-review', 'legacy']) assert(commands.some((c: any) => c.name === name), name + JSON.stringify(commands));
  await host.command('send_message', { sessionId, requestId: randomUUID(), message: '/legacy-conventional' }); await until(() => !host.mainBusy()); assert.equal(host.run?.status, 'completed', host.run?.error); assert(host.snapshot().extensionUi?.notifications.some(n => n.message === 'legacy SDK 1.6.1'));
  await host.command('marketplace', { action: 'uninstall', id: legacy.id });
  console.log('No-toolchain legacy host aliases and convention-only extensions/skills/prompts loaded in the real runtime');
  const folder = join(root, 'local-import'); mkdirSync(folder);
  for (const [path, bytes] of files()) { mkdirSync(join(folder, path, '..'), { recursive: true }); writeFileSync(join(folder, path), bytes); }
  const local = await host.command('marketplace', { action: 'install', source: folder, confirmed: true }); assert.equal(local.name, 'fixture-pi-package'); assert((await view()).commands.some((c: any) => c.name === 'market-command')); await host.command('marketplace', { action: 'uninstall', id: local.id });
  const tgz = join(root, 'local.tgz'); writeFileSync(tgz, archive);
  const imported = await host.command('marketplace', { action: 'install', source: tgz, digest: { sha256: digest(archive) }, confirmed: true }); assert.equal(imported.sha256, digest(archive)); await host.command('marketplace', { action: 'uninstall', id: imported.id });
  host.marketplace.configureCurated(registry + '/curated.json'); const remote = await host.marketplace.discover('fixture'); assert(remote.packages.some(p => p.name === 'fixture-pi-package'));
  offline = true; const cached = await host.command('marketplace', { action: 'install', source: 'curated:fixture-pi-package', confirmed: true }); assert.equal(cached.sha256, digest(archive)); assert((await host.marketplace.discover()).diagnostic); await host.command('marketplace', { action: 'uninstall', id: cached.id });
  console.log('Marketplace verified: search, SHA, lifecycle isolation, commands/tools/skills/prompts, resource filters, update, uninstall; 13 malicious inputs rejected without residue');
} finally { process.env.PATH = oldPath; await host.close(); server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
