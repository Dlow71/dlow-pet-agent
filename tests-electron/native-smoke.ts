import { openMoreTools } from '../tests/helpers/navigation.ts';
import { chromium } from 'playwright-core';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ownProcessTree } from '../apps/desktop/electron/process-tree';
import {
  assertSmokeBuildInfo, clearedSmokeEnvironment, exerciseManualUpdateChecks,
  PREVIEW_UPDATE_ERROR, readSmokeBuildInfo, updateFixture,
} from './smoke-updates';

const root = process.cwd(),
  desktop = resolve('apps/desktop');
const require = createRequire(join(desktop, 'package.json'));
const packagedIndex = process.argv.indexOf('--packaged');
const executable =
  packagedIndex >= 0 ? resolve(process.argv[packagedIndex + 1]) : require('electron');
const runtimeResources = packagedIndex >= 0
  ? resolve(dirname(executable), process.platform === 'darwin' ? '../Resources/runtime' : 'resources/runtime')
  : resolve('apps/desktop/resources');
const buildInfo = readSmokeBuildInfo(desktop, packagedIndex >= 0 ? executable : undefined);
assertSmokeBuildInfo(buildInfo, JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version);
if (!buildInfo.preview) {
  assert.equal(packagedIndex >= 0, true, 'Formal native updates require a packaged application');
  assert(['darwin/arm64', 'win32/x64'].includes(process.platform + '/' + process.arch), 'Unsupported release platform');
}
const updateFeed = updateFixture(buildInfo.version);
const windowsUpdates = process.platform === 'win32';
const manifestPath = windowsUpdates ? '/updates/electron.yml' : '/updates/electron-mac.yml';
let updateRequests = 0;
const nativeUpdateChecks: string[] = [];
const dataDir = mkdtempSync(join(tmpdir(), 'dlow-electron-native-'));
mkdirSync(resolve('.local/m4-evidence'), { recursive: true });
const portServer = createServer();
await new Promise<void>((r) => portServer.listen(0, '127.0.0.1', r));
const port = (portServer.address() as any).port;
await new Promise<void>((r) => portServer.close(() => r()));
let providerCalls = 0;
let browserCalls = 0;
let sharedCalls = 0, receipts = 0, downloads = 0;
let browserAccessMode = 'default';
let cancelledStreamClosed = false;
let fixtureError: unknown;
let mcpCalls = 0;
const mcpMarker = join(dataDir, 'mcp-actual.txt'), mcpPid = join(dataDir, 'mcp-pid.txt');
const runtimePids = new Set<number>();
function chunk(res: ServerResponse, delta: unknown, finish: string | null = null) {
  res.write(
    `data: ${JSON.stringify({ id: 'native-fixture', object: 'chat.completion.chunk', created: 1700000000, model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
  );
}
const site = createServer((req, res) => {
  if (req.url?.startsWith('/updates/')) {
    if (new URL(req.url, 'http://localhost').pathname !== manifestPath) {
      fixtureError = new Error('Update smoke must not request any installer bytes');
      res.writeHead(500); res.end(); return;
    }
    updateRequests++;
    res.writeHead(updateFeed.offline ? 503 : 200, { 'Content-Type': 'text/yaml', 'Cache-Control': 'no-store' });
    const manifest = windowsUpdates
      ? `version: ${updateFeed.version}\npath: Waven-${updateFeed.version}-win-x64.exe\nsha512: ${Buffer.alloc(64).toString('base64')}\n`
      : updateFeed.manifest();
    res.end(updateFeed.offline ? 'Isolated offline fixture' : manifest);
    return;
  }
  if (req.url === '/submit') { receipts++; res.end('received'); return; }
  if (req.url === '/export') {
    downloads++;
    res.writeHead(200,{'content-type':'text/csv','content-disposition':'attachment; filename="verified.csv"'});
    res.end('row,total\n72,98765\n'); return;
  }
  if (req.url !== '/v1/chat/completions') {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><title>Isolated browser fixture</title><h1>Real page</h1>
      <button onclick="fetch('/submit').then(()=>setTimeout(()=>document.querySelector('p').textContent='Job 72 complete',650))">Submit job</button>
      <a href="/export" download>Export</a><p>Pending</p><input hidden type=password value="private-fixture-field">`);
    return;
  }
  void (async () => {
    let body = '';
    for await (const c of req) body += c;
    const request = JSON.parse(body);
    assert.equal(req.headers.authorization, 'Bearer native-fixture-key');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const latestUser = JSON.stringify(
      request.messages.filter((m: any) => m.role === 'user').at(-1)?.content,
    );
    if (latestUser.includes('NATIVE_MCP_TEST')) {
      if (mcpCalls++ === 0) {
        assert(request.tools.some((t: any) => t.function.name === 'mcp__native__add'));
        chunk(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'native-mcp', type: 'function', function: { name: 'mcp__native__add', arguments: '{"a":19,"b":23}' } }] }); chunk(res, {}, 'tool_calls');
      } else { assert(JSON.stringify(request.messages).includes('actual sum=42')); chunk(res, { role: 'assistant', content: 'Native MCP returned actual sum=42.' }); chunk(res, {}, 'stop'); }
      res.end('data: [DONE]\n\n'); return;
    }
    if (latestUser.includes('NATIVE_SHARED_TEST')) {
      const names = request.tools.map((t:any)=>t.function.name);
      assert(names.includes('browser_inspect') && !names.includes('browser_open') && !names.includes('browser_tab'));
      assert(!names.includes('stage_learned_skill') && !names.includes('install_forged_plugin'));
      assert(!body.includes('private-fixture-field'));
      const last = request.messages.at(-1).content;
      const call = (name:string,args:any) => {
        chunk(res,{role:'assistant',tool_calls:[{index:0,id:'shared-'+sharedCalls,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
        chunk(res,{},'tool_calls');
      };
      switch (++sharedCalls) {
        case 1: call('browser_inspect',{}); break;
        case 2: call('browser_click',{ref:JSON.parse(last).controls.find((c:any)=>c.label==='Submit job').ref,waitFor:'Job 72 complete',timeoutMs:250}); break;
        case 3: assert.match(last,/timed out/i);call('browser_wait',{text:'Job 72 complete'}); break;
        case 4: {
          const observed = JSON.parse(last);
          assert.equal(observed.evidence,'observed');
          call('browser_download',{ref:observed.controls.find((c:any)=>c.label==='Export').ref}); break;
        }
        case 5: {
          const result = JSON.parse(last);
          assert.equal(result.evidence,'downloaded');assert.equal(result.name,'verified.csv');
          assert.match(result.sha256,/^[a-f0-9]{64}$/);
          chunk(res,{role:'assistant',content:'Observed Job 72 complete and verified file integrity.'});chunk(res,{},'stop');break;
        }
        default: throw Error('Unexpected tool replay');
      }
      res.end('data: [DONE]\n\n');return;
    }
    if (latestUser.includes('NATIVE_BROWSER_TEST')) {
      if (browserAccessMode === 'full') {
        const instructions = JSON.stringify(request.messages.filter((m: any) => m.role === 'system'));
        assert(instructions.includes('network requests, enabled browser tools'), 'The model must receive the full-access browser policy');
        assert(!instructions.includes('This mode does not grant approval for browser'));
      }
      browserCalls++;
      if (browserCalls <= 2) {
        const name = browserCalls === 1 ? 'load_capability' : 'browser_open';
        assert(request.tools.some((t: any) => t.function.name === name));
        const args =
          browserCalls === 1
            ? { capability: 'browser' }
            : { url: `http://127.0.0.1:${(site.address() as any).port}/` };
        chunk(res, {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: `browser-tool-${browserCalls}`,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        });
        chunk(res, {}, 'tool_calls');
      } else {
        assert.equal(browserCalls, 3);
        assert(
          JSON.stringify(request.messages).includes('Real page'),
          'The actual bundled browser must read the fixture page',
        );
        chunk(res, { role: 'assistant', content: 'Verified real bundled browser content.' });
        chunk(res, {}, 'stop');
      }
      res.end('data: [DONE]\n\n');
      return;
    }
    if (latestUser.includes('CANCEL_NATIVE_TEST')) {
      res.on('close', () => {
        cancelledStreamClosed = true;
      });
      chunk(res, { role: 'assistant', content: 'Partial cancellable output' });
      return;
    }
    providerCalls++;
    if (providerCalls <= 2) {
      const name = providerCalls === 1 ? 'load_capability' : 'create_office';
      assert(request.tools.some((t: any) => t.function.name === name));
      const args =
        providerCalls === 1
          ? { capability: 'office' }
          : {
              format: 'docx',
              outputName: 'electron-native-report.docx',
              title: 'Electron native verification',
              paragraphs: ['Real editable output through Electron IPC and Pi.'],
            };
      chunk(res, {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: `native-tool-${providerCalls}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      });
      chunk(res, {}, 'tool_calls');
    } else {
      assert.equal(providerCalls, 3);
      chunk(res, { role: 'assistant', content: 'The real Word document was created.' });
      chunk(res, {}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  })().catch((error) => {
    fixtureError = error;
    res.end();
  });
});
await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
const env = clearedSmokeEnvironment(process.env, dataDir);
if (!buildInfo.preview) {
  // Check the embedded feed before overriding it. Never poll production from native smoke.
  env.DLOW_UPDATE_FEED_URL = `http://127.0.0.1:${(site.address() as any).port}/updates/`;
}
const args = [...(packagedIndex >= 0 ? [] : [desktop]), `--remote-debugging-port=${port}`];
let output = '';
function launch() {
  const child = spawn(executable, args, {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  for (const stream of [child.stderr, child.stdout])
    stream.on('data', (b) => { output = (output + b.toString()).slice(-5000); });
  return child;
}
let child = launch();
let tree = ownProcessTree(child.pid!);
let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
async function connect() {
  const end = Date.now() + 25000;
  for (;;) {
    if (child.exitCode !== null)
      throw new Error(`Electron exited with ${child.exitCode}: ${output}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) break;
    } catch {}
    if (Date.now() > end) throw new Error(`Electron startup timed out: ${output}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return chromium.connectOverCDP(`http://127.0.0.1:${port}`);
}
try {
  browser = await connect();
  const context = browser.contexts()[0];
  let page = context.pages().find((p) => p.url().startsWith('dlow://app/'));
  if (!page) page = await context.waitForEvent('page');
  await page.waitForFunction(
    () => !!(window as any).dlowDesktop && !!document.querySelector('button'),
    null,
    { timeout: 20000 },
  );
  assert.equal(await page.evaluate(() => typeof (window as any).require), 'undefined');
  assert.equal(await page.evaluate(() => typeof (window as any).process), 'undefined');
  assert.deepEqual(readFileSync(join(runtimeResources, 'icon.png')), readFileSync(resolve('assets/branding/window-icon.png')));
  assert.deepEqual(readFileSync(join(runtimeResources, 'app-icon.png')), readFileSync(resolve('assets/branding/app-icon.png')));
  if (process.platform === 'darwin' && packagedIndex >= 0) {
    const contents = resolve(dirname(executable), '..');
    const bundleIcon = execFileSync('plutil', ['-extract', 'CFBundleIconFile', 'raw', '-o', '-', join(contents, 'Info.plist')], { encoding: 'utf8' }).trim();
    assert.deepEqual(readFileSync(join(contents, 'Resources', bundleIcon)), readFileSync(resolve('assets/branding/app-icon.icns')));
  }
  if (process.platform === 'win32') {
    const iconSource = packagedIndex >= 0
      ? join(dirname(executable), 'resources/runtime/icon.png')
      : resolve('apps/desktop/resources/icon.png');
    assert.deepEqual(readFileSync(iconSource), readFileSync(resolve('assets/branding/window-icon.png')));
    console.log(execFileSync('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('tests/helpers/windows-window-icon.ps1'),
      '-TargetProcessId', String(child.pid), '-SourcePath', iconSource,
      '-OutputPath', resolve('.local/m4-evidence/native-window-icon.png'),
    ], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim());
  }
  const invoke = async (name: string, args: any = {}) =>
    page!.evaluate(({ name, args }) => (window as any).dlowDesktop.invoke(name, args), {
      name,
      args,
    });
  const waitSnapshot = async (predicate: (s: any) => boolean) => {
    const deadline = Date.now() + 30000;
    for (;;) {
      if (fixtureError) throw fixtureError;
      const state = await invoke('get_snapshot');
      if (state.runtime.pid) runtimePids.add(state.runtime.pid);
      if (predicate(state)) return state;
      if (Date.now() > deadline)
        throw new Error(`Host state did not settle: ${JSON.stringify(state.run)}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  await assert.rejects(invoke('set_window_surface', { color: 'url(file:///invalid)' }), /Invalid window surface/);
  for (const theme of ['light', 'dark']) {
    if (await page.evaluate(() => document.documentElement.dataset.theme) !== theme)
      await page.locator('.topbar .theme-toggle').click();
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    if (process.platform === 'darwin') {
      assert.equal(await page.evaluate(() => document.documentElement.dataset.nativeChrome), 'mac');
      const colors: { title: string; shell: string } = await page.evaluate(() => ({
        title: getComputedStyle(document.querySelector('.native-window-titlebar')!).backgroundColor,
        shell: getComputedStyle(document.querySelector('.sidebar')!).backgroundColor,
      }));
      assert.equal(colors.title, colors.shell, 'Native title area and sidebar share one surface in both themes');
    }
    await page.evaluate(() => Promise.all(document.getAnimations()
      .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
      .map(animation => animation.finished.catch(() => {}))));
    await page.screenshot({ path: resolve(`.local/m4-evidence/native-theme-${theme}.png`) });
  }
  await page.locator('.topbar .theme-toggle').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  if (process.platform === 'darwin' && process.env.DLOW_VERIFY_TITLEBAR === '1') {
    const center = await page.locator('.topbar').evaluate(el => { const r=el.getBoundingClientRect(); return r.y+r.height/2; });
    await page.evaluate(y => { const dot=document.createElement('div'); dot.id='titlebar-alignment-reference'; Object.assign(dot.style,{position:'fixed',left:'180px',top:`${y-2}px`,width:'4px',height:'4px',background:'#ff00ff',zIndex:'99999',pointerEvents:'none'});document.body.append(dot); },center);
    await page.screenshot({ path: resolve('.local/m4-evidence/titlebar-dom-reference.png') });
    const alignmentArgs = [resolve('tests/helpers/mac-titlebar-alignment.swift'), String(child.pid), resolve('.local/m4-evidence/titlebar-alignment.png'), String(await page.evaluate(() => innerWidth))];
    const alignment = await new Promise<string>((resolve, reject) => {
      const probe = spawn('swift', alignmentArgs, { stdio: ['ignore','pipe','pipe'] });
      let output = '';
      probe.stdout.on('data', value => output += value);
      probe.stderr.on('data', value => output += value);
      probe.once('error', reject);
      probe.once('exit', code => code === 0 ? resolve(output) : reject(new Error(output)));
    });
    console.log(alignment);
    await page.locator('#titlebar-alignment-reference').evaluate(el=>el.remove());
  }
  const snapshot = await invoke('get_snapshot');
  const chinese = snapshot.settings.language === 'zh';
  await page.getByRole('button', { name: chinese ? '更多工具' : 'More tools', exact: true }).click();
  await page.getByRole('button', { name: chinese ? '插件广场' : 'Plugins', exact: true }).click();
  await page.getByRole('heading', { name: chinese ? '让想法，多一些可能。' : 'Give your ideas more possibilities.', exact: true }).waitFor();
  await page.getByText('dlow-plan-mode', { exact: true }).waitFor();
  await page.screenshot({ path: resolve('.local/m4-evidence/native-plugins.png') });
  await page.getByRole('button', { name: chinese ? '对话' : 'Chat', exact: true }).click();
  assert.equal(snapshot.runtime.state, 'stopped');
  assert.equal(snapshot.settings.provider.hasApiKey, false);
  assert(snapshot.sessions[0].isDraft);
  assert(snapshot.skills.length >= 3);
  await assert.rejects(
    invoke('arbitrary_shell', { command: 'echo forbidden' }),
    /Unknown desktop command/,
  );
  const reminder = await invoke('create_reminder', {
    title: 'Electron smoke reminder',
    dueAt: Date.now() + 600000,
    operationId: randomUUID(),
  });
  assert.equal(reminder.status, 'pending');
  const settings = snapshot.settings;
  settings.language = 'en';
  settings.provider.baseUrl = `http://127.0.0.1:${(site.address() as any).port}/v1`;
  settings.provider.model = 'fixture-model';
  settings.provider.keyStorage = 'local';
  await invoke('save_settings', { settings, apiKey: 'native-fixture-key' });
  // Exercise the actual packaged Electron renderer, including native range movement.
  await page.getByRole('button', { name: 'Change model', exact: true }).click();
  const modelPicker = page.getByRole('dialog', { name: 'Select model', exact: true });
  await modelPicker.waitFor();
  const pickerBox = (await modelPicker.boundingBox())!;
  assert(pickerBox.x >= 0 && pickerBox.y >= 0 && pickerBox.x + pickerBox.width <= await page.evaluate(() => innerWidth));
  await page.getByRole('combobox', { name: 'Search models', exact: true }).fill('fixture');
  await modelPicker.getByRole('option').first().waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Change reasoning level', exact: true }).click();
  const reasoning = page.getByRole('slider', { name: 'Reasoning effort', exact: true });
  await reasoning.waitFor();
  await reasoning.evaluate(el => Promise.all(el.closest('.floating-panel')!.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))));
  const beforeReasoning = (await invoke('get_snapshot')).settings.provider.reasoning;
  const thumb = await reasoning.evaluate(el => parseFloat(getComputedStyle(el).getPropertyValue('--reason-thumb-size')));
  const rangeMax = Number(await reasoning.getAttribute('max'));
  assert(rangeMax > 0);
  // Land between ticks on the opposite half, even when the model defaults to high.
  const fraction = Number(await reasoning.inputValue()) > rangeMax / 2 ? 0.23 : 0.77;
  const snapped = Math.round(rangeMax * fraction);
  // Locator hover waits for layout stability before using native pointer input.
  await reasoning.hover({ position: { x: thumb / 2, y: (await reasoning.boundingBox())!.height / 2 } });
  const rangeBox = (await reasoning.boundingBox())!;
  await page.mouse.down();
  await page.waitForFunction(() => (document.querySelector('.reasoning-content') as HTMLElement)?.dataset.dragging === 'true');
  await page.mouse.move(rangeBox.x + thumb / 2 + (rangeBox.width - thumb) * fraction, rangeBox.y + rangeBox.height / 2, { steps: 20 });
  const reasoningPreview = Number(await reasoning.inputValue());
  assert.equal(await reasoning.getAttribute('step'), 'any');
  assert(Math.abs(reasoningPreview / rangeMax - fraction) < 0.02, 'Dragging follows the pointer continuously');
  assert.equal(await reasoning.getAttribute('aria-valuenow'), String(snapped), 'The preview names a supported level');
  assert.equal((await invoke('get_snapshot')).settings.provider.reasoning, beforeReasoning, 'Dragging cannot save before release');
  await page.mouse.up();
  const changedReasoning = await waitSnapshot(s => s.settings.provider.reasoning !== beforeReasoning);
  assert.equal(Number(await reasoning.inputValue()), snapped, 'Release snaps to the closest level');
  await page.keyboard.press('Escape');
  await invoke('save_settings', {
    settings: { ...changedReasoning.settings, provider: { ...changedReasoning.settings.provider, reasoning: beforeReasoning } }, apiKey: null,
  });
  assert.equal(providerCalls, 0, 'Inspecting controls never calls the model');
  const catalog = await invoke('marketplace');
  const offline = catalog.packages.filter((item: any) => item.source.startsWith('curated:'));
  assert.deepEqual(offline.map((item: any) => item.name).sort(), ['dlow-plan-mode', 'dlow-git-checkpoint', 'dlow-expert-panel', 'dlow-skill-learner', 'dlow-plugin-forge'].sort());
  assert.equal(catalog.packages.filter((item: any) => item.category === 'Community').length, 3);
  for (const item of offline) {
    const installed = await invoke('marketplace', { action: 'install', source: item.source, confirmed: true });
    assert.equal(installed.sha256, item.sha256);
  }
  const commands = (await invoke('list_commands')).commands;
  for (const name of ['plan', 'checkpoints', 'rollback', 'council', 'contemplate', 'learn', 'forge-plugin']) assert(commands.some((c: any) => c.name === name));
  for (const command of ['/plan', '/plan off', '/checkpoints', '/rollback']) {
    await invoke('send_message', { sessionId: snapshot.activeSessionId, requestId: randomUUID(), message: command });
    const state = await waitSnapshot(s => s.run && !['starting', 'running'].includes(s.run.status)); assert.equal(state.run.status, 'completed', state.run.error); assert.equal(state.pendingExtensionUi.length, 0);
  }
  const mcpScript = join(dataDir, 'mcp-server.mjs'); writeFileSync(mcpScript, readFileSync(resolve('tests/fixtures/mcp-server.mjs')));
  await invoke('mcp_config', { action: 'save', server: 'native', config: { command: join(runtimeResources, process.platform === 'win32' ? 'node.exe' : 'node'), args: [mcpScript, mcpMarker, mcpPid], exposure: 'direct' } });

  const message = {
    sessionId: snapshot.activeSessionId,
    requestId: randomUUID(),
    message: 'Create a Word report for the native integration test.',
  };
  await invoke('send_message', message);
  const completed = await waitSnapshot(
    (s) => s.run && !['starting', 'running'].includes(s.run.status),
  );
  assert.equal(completed.run.status, 'completed', completed.run.error);
  if (fixtureError) throw fixtureError;
  assert.equal(providerCalls, 3);
  const artifact = completed.assets.find((a: any) => a.name === 'electron-native-report.docx');
  assert(artifact && artifact.size > 1000, 'A real Word file must be registered');
  const preview = await invoke('preview_asset', { id: artifact.id });
  assert(JSON.stringify(preview).includes('Real editable output through Electron IPC and Pi.'));
  assert(!JSON.stringify(completed).includes('native-fixture-key'));
  await invoke('send_message', message);
  assert.equal(providerCalls, 3, 'A retried request must not run the provider twice');
  const sourcePath = join(dataDir, 'sessions', snapshot.activeSessionId + '.jsonl');
  const beforeFork = readFileSync(sourcePath, 'utf8');
  const assistant = page.locator('.message-assistant').filter({ hasText: 'The real Word document was created.' });
  await assistant.getByRole('button', { name: 'Fork from here', exact: true }).click();
  const forked = await waitSnapshot(s => s.activeSessionId !== snapshot.activeSessionId);
  const forkSession = forked.sessions.find((s: any) => s.id === forked.activeSessionId);
  assert(forkSession.messages.some((m: any) => m.text === 'The real Word document was created.'));
  assert.equal(readFileSync(sourcePath, 'utf8'), beforeFork, 'Fork never rewrites the original JSONL');
  await invoke('select_session', { id: snapshot.activeSessionId });
  await invoke('send_message', { ...message, requestId: randomUUID(), message: 'NATIVE_MCP_TEST' });
  const mcpCompleted = await waitSnapshot(s => s.run && !['starting', 'running'].includes(s.run.status));
  assert.equal(mcpCompleted.run.status, 'completed', mcpCompleted.run.error); assert.equal(readFileSync(mcpMarker, 'utf8'), '42\n');
  await invoke('mcp_status');
  const engine = (await invoke('get_snapshot')).engine;
  assert.equal(engine.sdkVersion, '1.6.1'); assert(engine.extensionCount >= 9); assert.equal(engine.mcpServerCount, 1); assert.equal(engine.mcpToolCount, 1);
  assert((await invoke('get_snapshot')).modelProxyActive);
  for (const notification of (await invoke('get_snapshot')).extensionUi.notifications) await invoke('dismiss_extension_notification', { id: notification.id });
  for (const group of await page.locator('.tool-group').all()) await group.locator(':scope > summary').click();
  await openMoreTools(page);
  await page.locator('.engine-status > summary').click(); await page.getByText('Key isolation active', { exact: true }).waitFor();
  await page.screenshot({ path: resolve('.local/m4-evidence/native-engine-and-fork.png') });
  await page.locator('.engine-status > summary').click();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    (window as any).__modelDelta = '';
    (window as any).dlowDesktop.on('domain-event', (event: any) => {
      if (event.type === 'message.delta') (window as any).__modelDelta += event.payload.delta;
    });
  });
  await invoke('send_message', {
    ...message,
    requestId: randomUUID(),
    message: 'CANCEL_NATIVE_TEST',
  });
  await page.waitForFunction(
    () => (window as any).__modelDelta.includes('Partial cancellable output'),
    null,
    { timeout: 15000 },
  );
  await assert.rejects(invoke('save_settings', { settings }), /current task/);
  await assert.rejects(invoke('quit_app'), /current task/);
  const stopAction = page.getByTitle('Stop agent', { exact: true });
  await stopAction.waitFor();
  const stopGeometry = await stopAction.evaluate(button => {
    const outer = button.getBoundingClientRect();
    const icon = button.querySelector('svg')!.getBoundingClientRect();
    return { x: Math.abs(outer.x + outer.width / 2 - icon.x - icon.width / 2), y: Math.abs(outer.y + outer.height / 2 - icon.y - icon.height / 2) };
  });
  assert(stopGeometry.x < 0.5 && stopGeometry.y < 0.5, 'The actual native Stop icon is centered');
  await stopAction.click();
  await waitSnapshot((s) => s.run?.status === 'cancelled');
  const cancellationEnd = Date.now() + 10000;
  while (!cancelledStreamClosed && Date.now() < cancellationEnd)
    await new Promise((r) => setTimeout(r, 20));
  assert(cancelledStreamClosed, 'Cancellation must close the actual provider connection');
  for (const mode of ['default', 'full', 'default']) {
    browserAccessMode = mode;
    browserCalls = 0;
    let approvals = 0;
    await invoke('set_access_mode', { mode });
    await invoke('send_message', {
      ...message,
      requestId: randomUUID(),
      message: `NATIVE_BROWSER_TEST ${mode}`,
    });
    for (;;) {
      const state = await waitSnapshot(
        (s) => s.approvals.length || !['starting', 'running'].includes(s.run?.status),
      );
      if (mode === 'full') assert.equal(state.approvals.length, 0, 'Full access must not ask for browser approval');
      for (const approval of state.approvals) {
        assert.equal(approval.capability, 'browser');
        approvals++;
        await invoke('resolve_approval', { id: approval.id, allow: true });
      }
      if (!['starting', 'running'].includes(state.run?.status)) {
        assert.equal(state.run.status, 'completed', state.run.error);
        break;
      }
    }
    if (fixtureError) throw fixtureError;
    assert.equal(browserCalls, 3);
    assert.equal(approvals > 0, mode !== 'full', 'Returning to default must restore the browser approval');
  }
  const computer = await invoke('inspect_computer_use');
  assert.equal(typeof computer.available, 'boolean');
  assert.equal(typeof computer.supported, 'boolean');
  const url = `http://127.0.0.1:${(site.address() as any).port}/`;
  const beforeOpen = new Set(context.pages());
  await invoke('open_chat_link', { sessionId: snapshot.activeSessionId, href: url });
  const remoteEnd = Date.now() + 10000;
  let remote = context.pages().find((p) => !beforeOpen.has(p) && p.url() === url);
  while (!remote && Date.now() < remoteEnd) {
    await new Promise((r) => setTimeout(r, 100));
    remote = context.pages().find((p) => !beforeOpen.has(p) && p.url() === url);
  }
  assert(remote, 'Embedded browser must load a real page');
  await remote.waitForLoadState();
  assert.equal(await remote.evaluate(() => typeof (window as any).dlowDesktop), 'undefined');
  assert.equal(await remote.evaluate(() => typeof (window as any).require), 'undefined');
  await assert.rejects(
    invoke('open_chat_link', { sessionId: snapshot.activeSessionId, href: 'javascript:alert(1)' }),
  );
  // Exercise real side-tab clicks, mounted state, and native view visibility.
  await page.locator('.side-panel-launcher').click();
  const sidePanel = page.locator('.workbench-side-panel');
  const start = sidePanel.getByRole('region', { name: 'New tab', exact: true });
  await start.getByRole('button', { name: /Terminal Run/ }).click();
  await sidePanel.locator('.terminal-toolbar [role="status"]').getByText('Connected', { exact: true }).waitFor();
  // A successful PTY spawn does not mean PowerShell is ready to accept input.
  // Exercise the actual xterm panel, including its terminal protocol responses,
  // and check the rendered output rather than raw ConPTY control sequences.
  const terminal = sidePanel.locator('.terminal-surface');
  const windows = process.platform === 'win32';
  await page.waitForFunction((win) => {
    const text = document.querySelector('.terminal-surface .xterm-rows')?.textContent ?? '';
    return win ? /PS\s[\s\S]*>/.test(text) : /\S/.test(text);
  }, windows, { timeout: 20000 }).catch(() => {
    throw new Error('The interactive shell did not render its initial prompt');
  });
  const input = terminal.locator('.xterm-helper-textarea');
  await input.focus();
  // The expected marker never occurs in the input, so echo alone cannot pass.
  await input.pressSequentially(windows ? "'DLOW_'+'PTY_READY'" : "echo DLOW_''PTY_READY", { delay: 15 });
  await input.press('Enter');
  await page.waitForFunction(() =>
    document.querySelector('.terminal-surface .xterm-rows')?.textContent?.includes('DLOW_PTY_READY'),
    null, { timeout: 15000 },
  ).catch(() => {
    throw new Error('Terminal prompt appeared but the interactive command did not return its result');
  });
  await page.evaluate(() => { (window as any).__terminalSurface = document.querySelector('.terminal-surface'); });
  await page.locator('.side-panel-launcher').click();
  const startAddress = start.getByRole('textbox', { name: 'Website or document address', exact: true });
  await startAddress.fill(url);
  await startAddress.press('Enter');
  await sidePanel.locator('[data-side-tab="browser"][aria-selected="true"]').waitFor();
  await page.locator('.side-panel-launcher').click();
  await startAddress.fill('unfinished native draft');
  await sidePanel.locator('[data-side-tab="terminal"]').click();
  assert.equal(await sidePanel.locator('.side-panel-tab').count(), 3, 'Selecting a tool keeps the start tab');
  assert.equal(await page.evaluate(() => (window as any).__terminalSurface === document.querySelector('.terminal-surface')), true);
  await sidePanel.locator('[data-side-tab="start"]').click();
  assert.equal(await startAddress.inputValue(), 'unfinished native draft');
  await page.screenshot({ path: resolve(`.local/side-tabs-${process.platform}.png`) });
  await sidePanel.locator('[data-side-tab="start"]').press('ArrowLeft');
  await sidePanel.locator('[data-side-tab="browser"][aria-selected="true"]').waitFor();
  assert.equal(await sidePanel.locator('.side-panel-tab').evaluateAll(tabs => tabs.every(tab => {
    const box = tab.getBoundingClientRect();
    const close = tab.querySelector('.side-panel-tab-close')!.getBoundingClientRect();
    return close.left >= box.left && close.right <= box.right && close.top >= box.top && close.bottom <= box.bottom;
  })), true);
  await sidePanel.getByRole('button', { name: 'Close Terminal tab', exact: true }).click();
  assert.equal(await sidePanel.locator('.terminal-panel').count(), 0);
  assert.equal(await sidePanel.locator('[data-side-tab="browser"]').getAttribute('aria-selected'), 'true');
  const share = sidePanel.getByRole('button',{name:'Share next turn',exact:true});
  await share.click();
  await sidePanel.getByRole('button',{name:'Take back control'}).click();
  await share.click();
  await sidePanel.getByRole('button',{name:'Take back control'}).waitFor();
  await invoke('send_message',{...message,requestId:randomUUID(),message:'NATIVE_SHARED_TEST'});
  for (;;) {
    const state = await waitSnapshot(s=>s.approvals.length || !['starting','running'].includes(s.run?.status));
    for(const approval of state.approvals){
      assert.equal(approval.capability,'browser');
      await invoke('resolve_approval',{id:approval.id,allow:true});
    }
    if(!['starting','running'].includes(state.run?.status)){
      if(fixtureError)throw fixtureError;
      assert.equal(state.run.status,'completed',state.run.error);
      const file=state.assets.find((a:any)=>a.name==='verified.csv');
      assert(file);
      assert(JSON.stringify(await invoke('preview_asset',{id:file.id})).includes('98765'));
      break;
    }
  }
  assert.equal(sharedCalls,5); assert.equal(receipts,1); assert.equal(downloads,1);
  await share.waitFor();
  await sidePanel.getByRole('button', { name: 'Close Browser tab', exact: true }).click();
  assert.equal(await sidePanel.locator('[data-side-tab="start"]').getAttribute('aria-selected'), 'true');
  assert.equal(await startAddress.inputValue(), 'unfinished native draft');
  await sidePanel.locator('[data-side-tab="start"]').press('Delete');
  assert.equal(await sidePanel.count(), 0);
  await page.waitForFunction(() => document.activeElement === document.querySelector('.side-panel-launcher'));
  if (buildInfo.preview) {
    const update = await invoke('check_update');
    assert.equal(update.phase, 'error');
    assert.equal(update.error, PREVIEW_UPDATE_ERROR);
    assert.equal(update.mode, 'disabled');
    assert.equal(update.currentVersion, buildInfo.version);
    assert.equal(updateRequests, 0, 'Preview must not contact any update feed');
    nativeUpdateChecks.push('manual-preview-updates');
  } else if (windowsUpdates) {
    // Check the installed NSIS application's real electron-updater without downloading.
    for (const [version, phase] of [
      [buildInfo.version, 'current'], [updateFeed.higherVersion, 'available'],
      ['0.0.0', 'current'], [buildInfo.version, 'current'],
    ]) {
      updateFeed.version = version;
      const update = await invoke('check_update');
      assert.equal(update.mode, 'auto');
      assert.equal(update.phase, phase, JSON.stringify(update));
      assert.equal(update.version, phase === 'available' ? version : null);
      assert.equal(update.downloaded, 0);
      nativeUpdateChecks.push('windows-' + phase + '-' + version);
    }
    assert(updateRequests >= 4, 'Windows checks must reach the loopback feed');
    assert.ifError(fixtureError);
  } else {
    // Native IPC checks never invoke download_update/install_update. Stale-click
    // preflight and external-open recording belong to the protocol suite.
    nativeUpdateChecks.push(...await exerciseManualUpdateChecks(invoke, updateFeed, buildInfo.version));
    assert(updateRequests >= 6, 'Formal IPC checks must reach the loopback feed');
  }
  const final = await invoke('get_snapshot');
  assert(final.reminders.some((r: any) => r.id === reminder.id));
  await page.screenshot({ path: resolve('.local/electron-native-smoke.png') });
  await invoke('quit_app').catch(() => {});
  const quitEnd = Date.now() + 10000;
  while (child.exitCode === null && Date.now() < quitEnd)
    await new Promise((r) => setTimeout(r, 50));
  assert.equal(child.exitCode, 0, output);
  if (existsSync(mcpPid)) runtimePids.add(Number(readFileSync(mcpPid, 'utf8')));
  for (const pid of runtimePids) {
    let alive = true; const deadline = Date.now() + 5000;
    while (alive && Date.now() < deadline) { try { process.kill(pid, 0); await new Promise(r => setTimeout(r, 50)); } catch { alive = false; } }
    assert(!alive, `Owned runtime/MCP process ${pid} must exit with the application`);
  }
  const callsBeforeRestart = providerCalls;
  await browser.close().catch(() => {});
  tree.close();
  child = launch();
  tree = ownProcessTree(child.pid!);
  browser = await connect();
  const restoredContext = browser.contexts()[0];
  page = restoredContext.pages().find((p) => p.url().startsWith('dlow://app/'));
  if (!page) page = await restoredContext.waitForEvent('page');
  await page.waitForFunction(() => !!(window as any).dlowDesktop && !!document.querySelector('button'));
  const restored = await invoke('get_snapshot');
  assert.equal(restored.runtime.state, 'stopped', 'Restart must not automatically run the model');
  assert.equal(restored.settings.language, 'en');
  assert.equal(restored.settings.provider.hasApiKey, true);
  assert(restored.sessions.some((s: any) => s.id === snapshot.activeSessionId));
  const transcript = await invoke('get_transcript', { sessionId: snapshot.activeSessionId });
  assert(JSON.stringify(transcript).includes('Verified real bundled browser content.'), 'Committed history must survive restart');
  assert(JSON.stringify(transcript).includes('"evidence":"observed"'));
  assert(JSON.stringify(transcript).includes('"evidence":"downloaded"'));
  assert(restored.reminders.some((r: any) => r.id === reminder.id && r.status === 'pending'));
  assert(restored.assets.some((a: any) => a.id === artifact.id));
  assert(JSON.stringify(await invoke('preview_asset', { id: artifact.id })).includes('Real editable output'));
  assert.equal(providerCalls, callsBeforeRestart, 'Restart must not replay a completed request');
  await invoke('quit_app').catch(() => {});
  const restartQuitEnd = Date.now() + 10000;
  while (child.exitCode === null && Date.now() < restartQuitEnd)
    await new Promise((r) => setTimeout(r, 50));
  assert.equal(child.exitCode, 0, output);
  console.log(
    JSON.stringify({
      passed: true,
      packaged: packagedIndex >= 0,
      kind: 'native',
      updateFeed: buildInfo.preview ? 'disabled-preview' : 'loopback-override',
      updateRequests,
      timeoutsMs: { startup: 25000, quit: 10000 },
      checks: [
        'real-window',
        'native-light-dark-theme-toggle',
        'DLOWAPI-runtime-and-bundle-icons',
        ...(process.platform === 'win32' ? ['native-window-brand-icon-pixels'] : []),
        'offline-five-package-SHA-install-and-hot-reload',
        'non-Git-checkpoint-friendly-commands',
        'message-action-native-session-fork-preserves-source',
        'real-stdio-MCP-actual-sum-42',
        'live-engine-proxy-extension-and-MCP-status',
        'no-owned-runtime-or-MCP-process-after-quit',
        'model-picker-and-continuous-reasoning-drag',
        'sandboxed-preload',
        'IPC-whitelist',
        'durable-reminder',
        'IPC-Pi-Office-artifact-preview',
        'request-deduplication',
        'provider-stream-cancellation',
        'assistant-browser-and-approval',
        'shared-tab-timeout-recovery-and-verified-download',
        'full-access-browser-and-default-restoration',
        'busy-settings-and-quit-guard',
        'real-PTY',
        'computer-availability',
        'isolated-WebContentsView',
        'side-tabs-switch-close-and-preserve-state',
        ...nativeUpdateChecks,
        'graceful-quit',
        'restart-preserves-settings-sessions-reminders-and-artifacts',
      ],
    }),
  );
} catch (e) {
  await browser?.contexts()[0]?.pages().find(page => page.url().startsWith('dlow://app/'))
    ?.screenshot({ path: resolve('.local/electron-native-smoke-failed.png') }).catch(() => {});
  console.error(output);
  throw e;
} finally {
  await browser?.close().catch(() => {});
  tree.close();
  child.kill();
  site.closeAllConnections();
  await new Promise<void>((r) => site.close(() => r()));
  await new Promise((r) => setTimeout(r, 250));
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
