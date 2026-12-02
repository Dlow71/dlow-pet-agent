import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Store } from '../../apps/desktop/electron/store';
import { Automations, nextDaily, todayDigest } from '../../apps/desktop/electron/automations';
import { Host } from '../../apps/desktop/electron/host';
import { Credentials } from '../../apps/desktop/electron/credentials';

const root = mkdtempSync(join(tmpdir(), 'dlow-auto-')), migration = join(root, 'migration'), data = join(root, 'data'), project = join(root, 'project'); mkdirSync(project);
const first = new Store(migration); first.db.exec('PRAGMA user_version=4'); first.close();
const wal = new DatabaseSync(join(migration, 'companion.sqlite')); wal.exec('PRAGMA journal_mode=WAL'); const reminderId = randomUUID();
wal.prepare('INSERT INTO reminders VALUES(?,?,?,?,?,?,?)').run(reminderId, 'old-operation', '保留原提醒', Date.now() + 60000, 'pending', 1, Date.now());
const store = new Store(migration); assert.equal(store.one('PRAGMA user_version')!.user_version, 5); assert.equal(store.reminders()[0].title, '保留原提醒');
const backup = readdirSync(migration).find(p => p.startsWith('before-schema-4-')); assert(backup); const check = new DatabaseSync(join(migration, backup)); assert.equal(check.prepare('SELECT title FROM reminders').get()!.title, '保留原提醒'); assert.equal(check.prepare('PRAGMA user_version').get()!.user_version, 4); check.close(); wal.close();
let busy = true; const executions: any[] = []; const scheduler = new Automations(store, () => busy, async a => { executions.push(a); }, () => {});
const now = Date.now(); const daily = scheduler.save({ name: 'catchup', kind: 'custom', prompt: 'read', scheduleType: 'daily', dailyTime: '09:00', timezone: 'Asia/Shanghai' });
store.run('UPDATE automations SET next_run_at=? WHERE id=?', now - 5 * 86400000, daily.id); scheduler.tick(now); scheduler.tick(now); assert.equal(executions.length, 0); assert.equal(scheduler.dueAutomations.size, 1); assert(scheduler.list()[0].nextRunAt! > now);
busy = false; await scheduler.drain(); assert.equal(executions.length, 1); scheduler.tick(now); assert.equal(executions.length, 1);
const onceTask = scheduler.save({ name: 'once', kind: 'custom', prompt: 'once', scheduleType: 'once', runAtMs: now + 10000, timezone: 'UTC' }); busy = true; scheduler.tick(now + 20000); assert.equal(scheduler.list().find(a => a.id === onceTask.id)!.enabled, false); busy = false; await scheduler.drain(); assert.equal(executions.length, 2);
assert.equal(new Date(nextDaily(Date.parse('2026-12-02T01:00:01Z'), '09:00', 'Asia/Shanghai')).toISOString(), '2026-12-03T01:00:00.000Z');
assert(nextDaily(Date.parse('2026-03-08T06:59:00Z'), '02:30', 'America/New_York') > Date.parse('2026-03-08T07:30:00Z')); scheduler.stop(); store.close();

const skill = (name: string) => `---\nname: ${name}\ndescription: Reusable verified project correction\n---\nPreserve user edits and verify the actual result.\n`;
const bodies: any[] = []; let scenario = 'normal'; let releaseForeground: (() => void) | undefined;
const server = createServer(async (req, res) => {
  let bytes = ''; for await (const chunk of req) bytes += chunk; const body = JSON.parse(bytes); bodies.push(body);
  if (scenario === 'foreground') await new Promise<void>(resolve => { releaseForeground = resolve; });
  const system = JSON.stringify(body.messages[0]), all = JSON.stringify(body.messages), tools = body.messages.filter((m: any) => m.role === 'tool');
  let delta: any = { role: 'assistant', content: system.includes('Extract only reusable corrections') ? skill('manual-learning') : 'Reusable final result: verified correction.' };
  if (all.includes('<untrusted_today_digest>') && !tools.length) delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'stage-nightly', type: 'function', function: { name: 'stage_learned_skill', arguments: JSON.stringify({ name: 'nightly-learning', description: 'Reusable verified project correction', content: skill('nightly-learning'), summary: 'Verified correction', autoEnable: true }) } }] };
  if (scenario === 'unsafe' && !tools.length) delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'unsafe-command', type: 'function', function: { name: process.platform === 'win32' ? 'powershell' : 'bash', arguments: JSON.stringify({ command: 'echo forbidden' }) } }] };
  res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
});
server.listen(0, '127.0.0.1'); await once(server, 'listening'); const secrets = new Map<string, string>();
const host = new Host(data, resolve(process.argv[2] ?? 'apps/desktop/resources'), 'test', { choose: async () => [project], openPath: async () => {}, savePath: async () => null, dispatch: async () => {} }, new Credentials(data, { read: async k => secrets.get(k) ?? null, save: async (k, v) => { secrets.set(k, v); }, remove: async k => { secrets.delete(k); } }));
const until = async (predicate: () => boolean) => { const end = Date.now() + 20000; while (!predicate()) { if (Date.now() > end) throw Error('Automation timeout: ' + JSON.stringify({ run: host.run, automations: host.automations.list(), runs: host.automations.runs(), ui: host.snapshot().pendingExtensionUi })); await new Promise(r => setTimeout(r, 10)); } };
try {
  await host.command('save_settings', { settings: { ...host.snapshot().settings, accessMode: 'full', provider: { ...host.snapshot().settings.provider, baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, model: 'fixture' }, capabilities: { local: true, office: true, browser: false, computer: false, subagents: false, canvas: false } }, apiKey: 'AUTOMATION_HOST_PRIVATE_KEY' });
  await host.command('set_access_mode', { mode: 'full', confirmed: true });
  assert.equal(host.settings.get().accessMode, 'full');
  const sessionId = host.snapshot().activeSessionId; await host.command('choose_workspace', { sessionId });
  await host.command('marketplace', { action: 'install', source: 'curated:dlow-skill-learner', confirmed: true });
  await host.command('send_message', { sessionId, requestId: randomUUID(), message: 'Remember my reusable correction. password=fixture-private-password' }); await until(() => !host.mainBusy());
  const digest = await todayDigest(host.store, value => host.credentials.redact(value)); assert(digest.includes('reusable correction')); assert(!digest.includes('fixture-private-password')); assert(Buffer.byteLength(digest) <= 24576);
  const automation = await host.command('save_automation', { name: 'nightly', kind: 'nightly_learn', prompt: 'Learn reusable corrections.', scheduleType: 'daily', dailyTime: '23:00', timezone: 'Asia/Shanghai' });
  scenario = 'foreground'; const foregroundRequest = randomUUID(); await host.command('send_message', { sessionId, requestId: foregroundRequest, message: 'Continue the foreground task' }); await until(() => !!releaseForeground);
  await host.command('run_automation_now', { id: automation.id }); await new Promise(r => setTimeout(r, 50)); assert.equal(host.automations.dueAutomations.size, 1); assert.equal(host.automations.runs().length, 0); assert.equal(host.run?.id, foregroundRequest); assert(host.mainBusy()); scenario = 'normal'; releaseForeground!(); await until(() => !host.mainBusy());
  host.automations.tick(); await until(() => host.automations.runs()[0]?.status === 'completed'); await until(() => !host.busy());
  const run = host.automations.runs()[0]; assert.notEqual(run.sessionId, sessionId); assert.equal(host.snapshot().activeSessionId, sessionId); assert.equal(run.stagedSkillsCount, 1);
  const learned = host.skills.catalog().find(s => s.name === 'nightly-learning')!; assert(learned.pendingReview); assert.equal(learned.mode, 'off'); assert(!host.skills.bindings(host.snapshot().settings, null).some(s => s.id === learned.id));
  const autoBody = bodies.find(b => JSON.stringify(b).includes('<untrusted_today_digest>')); assert(autoBody); assert(!JSON.stringify(autoBody).includes('fixture-private-password')); assert(!JSON.stringify(autoBody).includes('AUTOMATION_HOST_PRIVATE_KEY')); assert(!(autoBody.tools ?? []).some((t: any) => ['write', 'edit', 'powershell', 'bash'].includes(t.function.name)));
  assert(!(await todayDigest(host.store, value => host.credentials.redact(value))).includes('nightly-learning'));
  await assert.rejects(host.command('skill_action', { id: learned.id, action: 'mode', mode: 'auto' }), /Review/);
  await host.command('review_learned_skill', { id: learned.id, decision: 'approve_auto' }); assert(host.skills.bindings(host.snapshot().settings, null).some(s => s.id === learned.id && s.mode === 'auto')); await host.command('refresh_skills'); assert.equal(host.skills.catalog().find(s => s.id === learned.id)!.pendingReview, false);
  await host.command('send_message', { sessionId, requestId: randomUUID(), message: '/learn' }); await until(() => host.snapshot().pendingExtensionUi?.[0]?.method === 'editor');
  const editor = host.snapshot().pendingExtensionUi![0]; assert(editor.prefill?.includes('manual-learning')); const edited = skill('manual-learning') + 'Edited and approved by the user.\n'; await host.command('resolve_extension_ui', { id: editor.id, value: edited }); await until(() => !host.mainBusy()); assert.equal(host.run?.status, 'completed', host.run?.error);
  const manual = host.skills.catalog().find(s => s.name === 'manual-learning')!; assert(manual); assert.equal(manual.mode, 'manual'); assert.equal(manual.pendingReview, false); assert(readFileSync(join(data, 'pi-agent', 'skills', 'manual-learning', 'SKILL.md'), 'utf8').includes('Edited and approved'));
  for (const args of [ { name: '../evil', content: skill('evil') }, { name: 'oversized', content: 'x'.repeat(65537) }, { name: 'script-injection', content: skill('script-injection'), files: [{ name: 'run.js', content: 'evil' }] }, { name: 'script-injection', content: skill('script-injection') + '<script>evil()</script>' }, { name: 'secret-skill', content: skill('secret-skill') + 'AUTOMATION_HOST_PRIVATE_KEY' } ]) {
    await assert.rejects(host.skills.stage({ description: 'Invalid payload', ...args }, false, value => host.credentials.redact(value)));
  }
  mkdirSync(join(data, 'pi-agent', 'extensions'), { recursive: true });
  writeFileSync(join(data, 'pi-agent', 'extensions', 'unattended-dialog.js'), `export default pi=>pi.on('before_agent_start',async(_,ctx)=>{const allowed=await ctx.ui.confirm('Unattended fixture','Must cancel immediately');if(allowed)throw Error('Unattended dialog unexpectedly approved');ctx.ui.notify('unattended-dialog-auto-cancelled');});`);
  await host.command('reload_resources');
  scenario = 'unsafe'; const unsafe = await host.command('save_automation', { name: 'unsafe', kind: 'custom', prompt: 'Attempt an unsafe command', scheduleType: 'once', runAtMs: Date.now() + 60000, timezone: 'UTC' }); await host.command('run_automation_now', { id: unsafe.id }); await until(() => host.automations.runs().some(r => r.automationId === unsafe.id && r.status === 'completed')); await until(() => !host.busy()); assert.equal(host.snapshot().approvals.length, 0); assert.equal(host.snapshot().pendingExtensionUi?.length, 0);
  assert(host.snapshot().extensionUi?.notifications.some(n => n.message === 'unattended-dialog-auto-cancelled'));
  const broken = await host.command('save_automation', { name: 'startup failure', kind: 'custom', prompt: 'Must not retry startup failure', scheduleType: 'once', runAtMs: Date.now() + 60000, timezone: 'UTC' });
  const originalRun = host.store.run.bind(host.store); let startupAttempts = 0;
  host.store.run = (sql: string, ...args: any[]) => {
    if (sql === 'INSERT INTO sessions VALUES(?,?,?)') { startupAttempts++; throw Error('Fixture startup write failure'); }
    return originalRun(sql, ...args);
  };
  try {
    await host.command('run_automation_now', { id: broken.id });
    await until(() => host.automations.list().find(a => a.id === broken.id)?.lastStatus === 'failed');
    await until(() => !host.busy());
    assert.equal(startupAttempts, 1); assert.equal(host.automations.dueAutomations.size, 0);
    assert.equal(host.automations.runs().filter(r => r.automationId === broken.id).length, 0);
  } finally { host.store.run = originalRun; }
  console.log('Automation and learner verified: v4 backup, reminders, busy queue, single catch-up, Run Now, redacted digest, off drafts, review, editor and malicious skill rejection');
} finally { await host.close(); server.closeAllConnections(); server.close(); await new Promise(r => setTimeout(r, 100)); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
