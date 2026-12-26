import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Host } from '../../apps/desktop/electron/host';
import { Credentials } from '../../apps/desktop/electron/credentials';
const root = mkdtempSync(join(tmpdir(), 'dlow-builtin-')), project = join(root, 'project'), data = join(root, 'data'); mkdirSync(project);
const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
git('init'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
writeFileSync(join(project, '.gitignore'), '.env\n'); writeFileSync(join(project, '.gitattributes'), '*.txt text eol=lf\n'); writeFileSync(join(project, 'lineend.txt'), 'preserve\r\nCRLF\r\n'); writeFileSync(join(project, 'file.txt'), 'base'); git('add', '.'); git('commit', '-m', 'fixture');
writeFileSync(join(project, 'file.txt'), 'original'); writeFileSync(join(project, 'staged.txt'), 'staged'); git('add', 'staged.txt'); writeFileSync(join(project, 'untracked.txt'), 'untracked old'); writeFileSync(join(project, '.env'), 'ignored-secret');
const head = git('rev-parse', 'HEAD').toString(), index = readFileSync(join(project, '.git', 'index'));
let mode = 'plan', step = 0; const bodies: any[] = [];
const server = createServer(async (req, res) => {
  let bytes = ''; for await (const chunk of req) bytes += chunk; const body = JSON.parse(bytes); bodies.push(body);
  const done = mode === 'plan' || step++ > 0;
  const delta = done ? { role: 'assistant', content: mode === 'plan' ? '1. Inspect project files\n2. Update file.txt\n3. Verify file contents' : 'Verified.' } : { role: 'assistant', tool_calls: [{ index: 0, id: 'write1', type: 'function', function: { name: mode === 'bash' ? process.platform === 'win32' ? 'powershell' : 'bash' : 'write', arguments: JSON.stringify(mode === 'bash' ? { command: process.platform === 'win32' ? 'Set-Content -Path bash.txt -Value actual-bash' : 'echo actual-bash > bash.txt' } : { path: 'file.txt', content: 'modified' }) } }] };
  res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: done ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
});
server.listen(0, '127.0.0.1'); await once(server, 'listening'); const values = new Map<string, string>();
const resources = resolve(process.argv[2] ?? 'apps/desktop/resources');
let chosen = project;
const host = new Host(data, resources, 'test', { choose: async () => [chosen], openPath: async () => {}, savePath: async () => null, dispatch: async () => {} }, new Credentials(data, { read: async k => values.get(k) ?? null, save: async (k, v) => { values.set(k, v); }, remove: async k => { values.delete(k); } }));
let lastMessage = ''; const events: any[] = []; host.on('domain-event', e => events.push(e));
const until = async (fn: () => boolean) => { const end = Date.now() + 20000; while (!fn()) { if (Date.now() > end) throw Error('Timeout: ' + JSON.stringify({ lastMessage, run: host.run, approvals: host.snapshot().approvals, ui: host.snapshot().pendingExtensionUi, events: events.slice(-5), bodies: bodies.length })); await new Promise(r => setTimeout(r, 10)); } };
const terminal = async () => { await until(() => !host.mainBusy()); assert.equal(host.run?.status, 'completed', host.run?.error); };
try {
  const curated = await host.command('marketplace'); assert(curated.packages.length >= 2);
  const installPath = process.env.PATH; const noTools = join(root, 'no-npm-git'); mkdirSync(noTools); process.env.PATH = noTools;
  try { for (const item of curated.packages.filter((p: any) => ['dlow-plan-mode', 'dlow-git-checkpoint', 'dlow-plugin-forge'].includes(p.name))) { assert(/^[a-f0-9]{64}$/.test(item.sha256)); const installed = await host.command('marketplace', { action: 'install', source: item.source, confirmed: true }); assert.equal(installed.sha256, item.sha256); } }
  finally { process.env.PATH = installPath; }
  host.runtime.stop();
  const commands = (await host.command('list_commands')).commands; for (const name of ['plan', 'checkpoints', 'rollback', 'forge-plugin', 'skill:plugin-forge']) assert(commands.some((c: any) => c.name === name));
  let sessionId = host.snapshot().activeSessionId;
  await host.command('choose_workspace', { sessionId });
  await host.command('save_settings', { settings: { ...host.snapshot().settings, accessMode: 'full', provider: { ...host.snapshot().settings.provider, baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, model: 'fixture' }, capabilities: { local: true, subagents: false, office: false, browser: false, computer: false } }, apiKey: 'builtin-host-only-key' });
  await host.command('set_access_mode', { mode: 'full' });
  const send = async (message: string) => { lastMessage = message; step = 0; await host.command('send_message', { sessionId, requestId: randomUUID(), message }); };
  await send('Which plugins and skills are available?'); await terminal();
  const prompt = bodies[0].messages.filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n');
  for (const name of ['/plan', '/checkpoints', '/rollback', '/forge-plugin', 'plugin-forge'])
    assert(prompt.includes(name), 'Model cannot discover ' + name);
  assert(prompt.includes('Create a zero-dependency desktop Pi plugin'), 'Plugin skill missing from model input');
  for (const command of ['/checkpoints', '/rollback']) { await send(command); await terminal(); assert.equal(host.snapshot().pendingExtensionUi?.length, 0); assert(host.snapshot().extensionUi?.notifications.some(n => n.message.includes('No checkpoints yet'))); }
  await send('/plan'); await terminal(); assert(host.snapshot().extensionUi?.statuses['dlow-plan']?.includes('Plan Mode'));
  await send('Make a numbered plan'); await terminal(); assert.equal(host.snapshot().extensionUi?.widgets['dlow-plan'].lines.length, 4);
  await host.command('reload_resources'); host.runtime.stop();
  mode = 'write'; await send('Attempt write during planning'); await terminal(); assert.equal(readFileSync(join(project, 'file.txt'), 'utf8'), 'original'); assert(JSON.stringify(bodies).includes('Planning mode: approve'));
  await send('/plan review'); await until(() => host.snapshot().pendingExtensionUi?.[0]?.method === 'select');
  let pending = host.snapshot().pendingExtensionUi![0]; await host.command('resolve_extension_ui', { id: pending.id, value: '开始执行 / Execute' });
  await until(() => host.snapshot().pendingExtensionUi?.[0]?.method === 'confirm'); pending = host.snapshot().pendingExtensionUi![0]; await host.command('resolve_extension_ui', { id: pending.id, confirmed: true }); await terminal();
  assert(!host.snapshot().extensionUi?.statuses['dlow-plan']);
  await send('Execute approved write'); await terminal(); assert.equal(readFileSync(join(project, 'file.txt'), 'utf8'), 'modified');
  let entries = readFileSync(join(data, 'sessions', sessionId + '.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)); const checkpoints = entries.filter(e => e.customType === 'dlow-checkpoint'); assert(checkpoints.length > 0);
  const point = checkpoints.find(e => git('show', e.data.tree + ':file.txt').toString() === 'original').data;
  writeFileSync(join(project, 'untracked.txt'), 'changed after checkpoint'); writeFileSync(join(project, 'later.txt'), 'new after checkpoint'); writeFileSync(join(project, 'lineend.txt'), 'changed line endings\n');
  await send('/rollback'); await until(() => host.snapshot().pendingExtensionUi?.[0]?.method === 'select'); pending = host.snapshot().pendingExtensionUi![0];
  const choice = pending.options?.find((value: string) => value.startsWith(point.id)); assert(choice); await host.command('resolve_extension_ui', { id: pending.id, value: choice });
  await until(() => host.snapshot().pendingExtensionUi?.[0]?.method === 'confirm'); pending = host.snapshot().pendingExtensionUi![0]; await host.command('resolve_extension_ui', { id: pending.id, confirmed: true }); await terminal();
  assert.equal(readFileSync(join(project, 'file.txt'), 'utf8'), 'original'); assert.equal(readFileSync(join(project, 'untracked.txt'), 'utf8'), 'untracked old'); assert(!existsSync(join(project, 'later.txt'))); assert.equal(readFileSync(join(project, '.env'), 'utf8'), 'ignored-secret'); assert.equal(git('rev-parse', 'HEAD').toString(), head); assert.deepEqual(readFileSync(join(project, '.git', 'index')), index);
  entries = readFileSync(join(data, 'sessions', sessionId + '.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)); const safety = entries.filter(e => e.customType === 'dlow-checkpoint').at(-1).data; assert(safety.label.includes('Before rollback')); assert.equal(git('show', safety.tree + ':file.txt').toString(), 'modified'); assert.equal(git('show', safety.tree + ':later.txt').toString(), 'new after checkpoint');
  assert.equal(readFileSync(join(project, 'lineend.txt'), 'utf8'), 'preserve\r\nCRLF\r\n');
  await send('/checkpoints'); await until(() => host.snapshot().pendingExtensionUi?.[0]?.method === 'select'); pending = host.snapshot().pendingExtensionUi![0]; await host.command('resolve_extension_ui', { id: pending.id, value: pending.options![0] }); await terminal();
  await host.command('create_session'); sessionId = host.snapshot().activeSessionId;
  chosen = join(root, 'personal'); mkdirSync(chosen); await host.command('choose_workspace', { sessionId });
  for (const command of ['/checkpoints', '/rollback']) { await send(command); await terminal(); assert.equal(host.snapshot().pendingExtensionUi?.length, 0); assert(host.snapshot().extensionUi?.notifications.some(n => n.message.includes('not a Git repository'))); }
  mode = 'write'; await send('Write outside a Git repository'); await terminal(); assert.equal(readFileSync(join(chosen, 'file.txt'), 'utf8'), 'modified');
  mode = 'bash'; await send('Run bash outside a Git repository'); await terminal(); assert.equal(readFileSync(join(chosen, 'bash.txt'), 'utf8').trim(), 'actual-bash');
  console.log('Non-Git standard package verified: actual write/bash and bilingual checkpoints/rollback notifications, no empty dialogs; empty Git repository commands are friendly');
  console.log('Offline Pi packages verified: plan blocks writes, persists/reloads, select+confirm approval, real checkpoint/rollback, safety snapshot, original HEAD/index and ignored files preserved');
} finally { await host.close(); server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
