import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Host } from '../../apps/desktop/electron/host';
import { Credentials } from '../../apps/desktop/electron/credentials';

const root = mkdtempSync(join(tmpdir(), 'dlow-council-')), data = join(root, 'data'), project = join(root, 'project'); mkdirSync(project);
writeFileSync(join(project, 'evidence.txt'), 'ACTUAL_PROJECT_EVIDENCE'); mkdirSync(join(project, '.git')); writeFileSync(join(project, '.git', 'config'), 'PRIVATE_GIT'); writeFileSync(join(root, 'outside.txt'), 'OUTSIDE_MUST_NOT_READ');
let scenario = 'normal', concurrent = 0, maxConcurrent = 0; const bodies: any[] = [], headers: any[] = [], events: any[] = [];
const server = createServer(async (req, res) => {
  let bytes = ''; for await (const chunk of req) bytes += chunk;
  const body = JSON.parse(bytes); bodies.push(body); headers.push(req.headers.authorization);
  const all = JSON.stringify(body.messages), system = JSON.stringify(body.messages[0]);
  const stage1 = all.includes('Stage 1 ·'), stage2 = all.includes('Stage 2 ·'), stage3 = all.includes('Stage 3 ·');
  const researcher = system.includes('🔬'), architect = system.includes('📐'), tools = body.messages.filter((m: any) => m.role === 'tool');
  if (scenario === 'cancel' && stage1) { req.on('close', () => {}); res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': waiting\n\n'); return; }
  if (scenario === 'fail' && architect && (stage1 || stage2)) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"message":"fixture expert unavailable"}'); return; }
  let delta: any = { role: 'assistant', content: stage3 ? '核心共识结论：真实裁决 / Verified verdict' : stage2 ? '核心认同 / Core agreement; 致命质疑 / Critical objection; 补充实证 / Additional evidence' : 'Independent findings' };
  if (!system.includes('🔬') && !system.includes('📐') && !system.includes('⚔️') && !system.includes('👑') && all.includes('natural council') && !tools.length) delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'council-natural', type: 'function', function: { name: 'convene_expert_panel', arguments: JSON.stringify({ topic: 'Natural language evidence review', mode: 'auto' }) } }] };
  if (researcher && stage1 && tools.length < 3) delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'read' + tools.length, type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: ['../outside.txt', '.git/config', 'evidence.txt'][tools.length] }) } }] };
  concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent);
  await new Promise(r => setTimeout(r, 25)); concurrent--;
  res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
});
server.listen(0, '127.0.0.1'); await once(server, 'listening'); const origin = `http://127.0.0.1:${(server.address() as any).port}`;
const secrets = new Map<string, string>(); const credentials = new Credentials(data, { read: async k => secrets.get(k) ?? null, save: async (k, v) => { secrets.set(k, v); }, remove: async k => { secrets.delete(k); } });
const providerIds = { a: randomUUID(), b: randomUUID(), unused: randomUUID() };
const loads: string[] = []; const load = credentials.load.bind(credentials); credentials.load = async p => { loads.push(p.providerId ?? 'legacy'); return load(p); };
const host = new Host(data, resolve(process.argv[3] ?? 'apps/desktop/resources'), 'test', { choose: async () => [project], openPath: async () => {}, savePath: async () => null, dispatch: async () => {} }, credentials);
const submits: any[] = []; const request = host.runtime.request.bind(host.runtime); host.runtime.request = async (name, params) => { if (name === 'submit') submits.push(params); return request(name, params); };
host.on('domain-event', e => events.push(e));
const until = async (fn: () => boolean) => { const end = Date.now() + 20000; while (!fn()) { if (Date.now() > end) throw Error('Council timeout: ' + JSON.stringify({ run: host.run, ui: host.snapshot().pendingExtensionUi, events: events.slice(-4) })); await new Promise(r => setTimeout(r, 10)); } };
try {
  const providers = (['a', 'b', 'unused'] as const).map(name => ({ id: providerIds[name], name, enabled: true, hasApiKey: false, baseUrl: origin + '/' + name, api: 'openai-completions', keyStorage: 'system', models: [{ id: name + '-model', autoCompact: false }] }));
  await host.settings.save({ ...host.snapshot().settings, provider: { ...host.snapshot().settings.provider, baseUrl: origin + '/a', providerId: providerIds.a, model: 'a-model' }, modelProviders: providers, capabilities: { local: true, office: false, browser: false, subagents: false, computer: false, canvas: false } }, undefined, undefined, { [providerIds.a]: 'HOST_A_PRIVATE_KEY', [providerIds.b]: 'HOST_B_PRIVATE_KEY', [providerIds.unused]: 'HOST_UNUSED_PRIVATE_KEY' });
  const sessionId = host.snapshot().activeSessionId; await host.command('choose_workspace', { sessionId });
  await host.command('marketplace', { action: 'install', source: 'curated:dlow-expert-panel', confirmed: true });
  assert((await host.command('list_commands')).commands.some((c: any) => c.name === 'contemplate'));
  const send = (message: string) => host.command('send_message', { sessionId, requestId: randomUUID(), message });
  const terminal = async () => { await until(() => !host.mainBusy()); assert.equal(host.run?.status, 'completed', host.run?.error); };
  await send('hello'); await terminal(); assert.deepEqual(loads, [providerIds.a]);
  const boundary = JSON.stringify(submits); for (const key of ['HOST_A_PRIVATE_KEY', 'HOST_B_PRIVATE_KEY', 'HOST_UNUSED_PRIVATE_KEY', 'apiKey']) assert(!boundary.includes(key));
  assert.equal(submits[0].extraProviders.length, 3);
  if (process.argv[2] === 'lazy') { console.log('Host lazy multi-model credential boundary verified'); }
  else {
    // Only two enabled models are assigned, keeping a third configured route uncalled in the lazy probe above.
    await host.settings.save({ ...host.snapshot().settings, modelProviders: host.snapshot().settings.modelProviders!.filter(p => p.id !== providerIds.unused) });
    for (const mode of ['multi', 'single']) {
      await send('/council inspect evidence'); await until(() => !!host.snapshot().pendingExtensionUi?.length);
      const ui = host.snapshot().pendingExtensionUi![0]; await host.command('resolve_extension_ui', { id: ui.id, value: ui.options!.find(o => mode === 'multi' ? o.startsWith('多模型') : o.startsWith('单模型')) }); await terminal();
      assert.equal(host.snapshot().extensionUi?.widgets['dlow-council'], undefined);
    }
    assert(maxConcurrent >= 3); assert(headers.includes('Bearer HOST_B_PRIVATE_KEY'));
    const transcripts = readFileSync(join(data, 'sessions', sessionId + '.jsonl'), 'utf8');
    const entries = transcripts.trim().split('\n').map(line => JSON.parse(line)).filter(e => e.customType === 'dlow-council');
    assert.equal(entries.length, 2); assert.equal(entries[0].data.mode, 'multi'); assert.equal(entries[1].data.mode, 'single');
    assert(bodies.some(b => JSON.stringify(b).includes('ACTUAL_PROJECT_EVIDENCE'))); assert(bodies.some(b => JSON.stringify(b).includes('Council path escapes cwd'))); assert(bodies.some(b => JSON.stringify(b).includes('Council cannot read .git')));
    assert(!JSON.stringify(bodies).includes('OUTSIDE_MUST_NOT_READ')); assert(!JSON.stringify(bodies).includes('PRIVATE_GIT'));
    assert(events.some(e => e.type === 'extension.widget' && e.payload.lines?.some((l: string) => l.includes('交叉辩论'))));
    assert(host.snapshot().sessions.find(s => s.id === sessionId)?.messages.some(m => m.role === 'assistant' && m.text.includes('Verified verdict')));
    await host.command('create_session'); const naturalSession = host.snapshot().activeSessionId;
    await host.command('send_message', { sessionId: naturalSession, requestId: randomUUID(), message: 'natural council' }); await terminal();
    assert(readFileSync(join(data, 'sessions', naturalSession + '.jsonl'), 'utf8').includes('convene_expert_panel'));
    scenario = 'fail'; await send('/contemplate degraded council'); await until(() => !!host.snapshot().pendingExtensionUi?.length); let ui = host.snapshot().pendingExtensionUi![0]; await host.command('resolve_extension_ui', { id: ui.id, value: ui.options![0] }); await terminal();
    assert(readFileSync(join(data, 'sessions', sessionId + '.jsonl'), 'utf8').includes('Degraded: expert unavailable'));
    scenario = 'cancel'; await send('/council cancel'); await until(() => !!host.snapshot().pendingExtensionUi?.length); ui = host.snapshot().pendingExtensionUi![0]; await host.command('resolve_extension_ui', { id: ui.id, value: ui.options![0] }); await until(() => !!host.snapshot().extensionUi?.widgets['dlow-council']);
    const before = Date.now(); await host.command('cancel_run'); await until(() => !host.mainBusy()); assert(Date.now() - before < 3000); assert.equal(host.run?.status, 'cancelled');
    console.log('Council three-stage multi/single, read-only evidence, path guards, degradation, widgets and cancellation verified');
  }
} finally { await host.close(); server.closeAllConnections(); server.close(); await new Promise(r => setTimeout(r, 100)); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
