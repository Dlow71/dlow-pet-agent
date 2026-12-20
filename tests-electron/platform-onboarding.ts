/** Cross-project native acceptance. Model responses are explicit local fixtures; no production account is used. */
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
const root = process.cwd(),
  desktop = resolve('apps/desktop');
const require = createRequire(join(desktop, 'package.json'));
const gatewayBinary = process.env.DLOW_GATEWAY_BIN ?? '/tmp/dlow-newapi-onboarding';
const canvasBinary = process.env.DLOW_CANVAS_BIN ?? '/tmp/dlow-canvas-onboarding';
const canvasWeb =
  process.env.DLOW_CANVAS_WEB ?? resolve('../AIProducts/ai-canvas-agent-onboarding/web/dist');
const directory = mkdtempSync(join(tmpdir(), 'dlow-platform-native-'));
mkdirSync(join(directory, 'gateway'));
const children: ReturnType<typeof spawn>[] = [];
const dbName = 'canvas_native_' + Date.now();
let dbCreated = false;
let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
let providerCalls = 0,
  imageCalls = 0;
let taskId = '';
let fixtureError: unknown;
const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a46sAAAAASUVORK5CYII=',
  'base64',
);
const provider = createServer((request, response) => {
  void (async () => {
    let raw = '';
    for await (const part of request) raw += part;
    if (request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({ object: 'list', data: [{ id: 'gpt-6.1-sol' }, { id: 'gpt-image-2.6' }] }),
      );
      return;
    }
    if (request.url === '/v1/images/generations') {
      imageCalls++;
      const input = JSON.parse(raw);
      assert.equal(input.model, 'gpt-image-2.6');
      assert.equal(input.n, 1);
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          created: Math.floor(Date.now() / 1000),
          data: [{ b64_json: image.toString('base64') }],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        }),
      );
      return;
    }
    assert.equal(request.url, '/v1/chat/completions');
    providerCalls++;
    const input = JSON.parse(raw);
    const latestTool = input.messages.filter((m: any) => m.role === 'tool').at(-1);
    const latestName =
      latestTool?.name ??
      input.messages
        .flatMap((m: any) => m.tool_calls ?? [])
        .find((call: any) => call.id === latestTool?.tool_call_id)?.function?.name;
    let tool: string | undefined,
      args: Record<string, unknown> = {};
    if (!latestTool) {
      tool = 'load_capability';
      args = { capability: 'canvas' };
    } else if (latestName === 'load_capability') {
      tool = 'canvas_image_config';
    } else if (latestName === 'canvas_image_config') {
      tool = 'canvas_generate_image';
      args = {
        prompt: 'Create a small blue square for integration verification.',
        count: 1,
        model: 'platform-image::gpt-image-2.6',
        size: '1024x1024',
        quality: 'low',
      };
    } else if (latestName === 'canvas_generate_image') {
      const value = JSON.parse(latestTool.content);
      taskId = value.taskId;
      assert(taskId);
      tool = 'canvas_generation_status';
      args = { taskId };
    } else if (latestName === 'canvas_generation_status') {
      const value = JSON.parse(latestTool.content);
      if (!value.assets?.length) {
        assert(!value.tasks?.some((t: any) => t.status === 'failed'), JSON.stringify(value.tasks));
        assert(providerCalls < 25, 'Canvas task did not finish');
        await new Promise((r) => setTimeout(r, 300));
        tool = 'canvas_generation_status';
        args = { taskId };
      }
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const delta = tool
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'native-canvas-' + providerCalls,
              type: 'function',
              function: { name: tool, arguments: JSON.stringify(args) },
            },
          ],
        }
      : {
          role: 'assistant',
          content:
            'The real Canvas task completed and its PNG was imported into this conversation.',
        };
    response.write(
      `data: ${JSON.stringify({ id: 'native-platform-fixture', object: 'chat.completion.chunk', model: 'gpt-6.1-sol', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
    );
    response.write(
      `data: ${JSON.stringify({ id: 'native-platform-fixture', object: 'chat.completion.chunk', model: 'gpt-6.1-sol', choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } })}\n\n`,
    );
    response.end('data: [DONE]\n\n');
  })().catch((error) => {
    fixtureError = error;
    response.statusCode = 500;
    response.end('fixture failed');
  });
});
async function port() {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const n = (server.address() as any).port;
  await new Promise<void>((r) => server.close(() => r()));
  return n as number;
}
function launch(name: string, binary: string, args: string[], env: NodeJS.ProcessEnv) {
  const log = openSync(join(directory, name + '.log'), 'w', 0o600);
  const child = spawn(binary, args, {
    cwd: join(directory, 'gateway'),
    env: { ...process.env, ...env },
    stdio: ['ignore', log, log],
  });
  children.push(child);
  return child;
}
async function ready(url: string) {
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw Error('Service did not start: ' + url);
}
async function api(
  base: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  method?: string,
) {
  const response = await fetch(base + path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = (await response.json()) as any;
  assert(
    response.ok && result.success,
    'Fixture API failed: ' + path + ' ' + (result.message ?? response.status),
  );
  return { result, headers: response.headers };
}
try {
  execFileSync('createdb', [dbName]);
  dbCreated = true;
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  const providerURL = 'http://127.0.0.1:' + (provider.address() as any).port;
  const gatewayPort = await port(),
    canvasPort = await port(),
    debugPort = await port();
  const gatewayURL = 'http://127.0.0.1:' + gatewayPort,
    canvasURL = 'http://127.0.0.1:' + canvasPort;
  const secret = randomBytes(32).toString('hex');
  launch('gateway', gatewayBinary, [], {
    PORT: String(gatewayPort),
    SQL_DSN: '',
    LOG_SQL_DSN: '',
    REDIS_CONN_STRING: '',
    SQLITE_PATH: join(directory, 'gateway.sqlite'),
    SESSION_SECRET: randomBytes(32).toString('hex'),
    DLOW_CANVAS_EXCHANGE_SECRET: secret,
    MEMORY_CACHE_ENABLED: 'false',
    CRITICAL_RATE_LIMIT: '100',
    GLOBAL_API_RATE_LIMIT: '2000',
  });
  await ready(gatewayURL + '/api/status');
  const password = randomBytes(9).toString('hex');
  await api(gatewayURL, '/api/setup', {
    username: 'fixtureadmin',
    password,
    confirmPassword: password,
    SelfUseModeEnabled: false,
  });
  const login = await api(gatewayURL, '/api/user/login', { username: 'fixtureadmin', password });
  const cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const adminHeaders = { Cookie: cookie, 'New-Api-User': String(login.result.data.id) };
  const options: Record<string, unknown> = {
    'theme.frontend': 'default',
    GroupRatio: JSON.stringify({ default: 1, text: 1, image: 1 }),
    UserUsableGroups: JSON.stringify({ text: 'Text', image: 'Image' }),
    GroupDisplayNames: JSON.stringify({ text: 'Text display', image: 'Image display' }),
    ModelRatio: JSON.stringify({ 'gpt-6.1-sol': 1 }),
    CompletionRatio: JSON.stringify({ 'gpt-6.1-sol': 1 }),
    ModelPrice: JSON.stringify({ 'gpt-image-2.6': 0.001 }),
    PlatformIntegration: JSON.stringify({
      groups: { text: ['text'], image: ['image'] },
      models: { 'gpt-6.1-sol': ['text'], 'gpt-image-2.6': ['image'] },
      defaults: {
        text: { group: 'text', model: 'gpt-6.1-sol' },
        image: { group: 'image', model: 'gpt-image-2.6' },
      },
      canvas_url: canvasURL,
    }),
  };
  for (const [key, value] of Object.entries(options))
    await api(gatewayURL, '/api/option/', { key, value }, adminHeaders, 'PUT');
  for (const [group, model] of [
    ['text', 'gpt-6.1-sol'],
    ['image', 'gpt-image-2.6'],
  ])
    await api(
      gatewayURL,
      '/api/channel/',
      {
        mode: 'single',
        channel: {
          name: 'Fixture ' + group,
          type: 1,
          key: 'fixture-upstream-key',
          base_url: providerURL,
          models: model,
          group,
          status: 1,
          priority: 0,
          weight: 1,
        },
      },
      adminHeaders,
    );
  const accountPassword = randomBytes(9).toString('hex');
  await api(
    gatewayURL,
    '/api/user/',
    {
      username: 'platformfixture',
      password: accountPassword,
      display_name: 'Platform test',
      role: 1,
    },
    adminHeaders,
  );
  const userLogin = await api(gatewayURL, '/api/user/login', {
    username: 'platformfixture',
    password: accountPassword,
  });
  await api(
    gatewayURL,
    '/api/user/manage',
    {
      id: userLogin.result.data.id,
      action: 'add_quota',
      mode: 'override',
      value: 1000000,
      request_id: randomUUID(),
      affiliate_reward_enabled: false,
    },
    adminHeaders,
  );
  const browserMetadata = JSON.parse(
    readFileSync(resolve('apps/desktop/resources/browser-runtime.json'), 'utf8'),
  );
  const adminBrowser = await chromium.launch({
    executablePath: resolve('apps/desktop/resources/browser-runtime', browserMetadata.executable),
    headless: true,
  });
  try {
    const adminContext = await adminBrowser.newContext({ viewport: { width: 1440, height: 1100 } });
    await adminContext.addCookies(
      login.headers.getSetCookie().map((value) => {
        const pair = value.split(';')[0];
        const i = pair.indexOf('=');
        return { name: pair.slice(0, i), value: pair.slice(i + 1), url: gatewayURL };
      }),
    );
    await adminContext.addInitScript(
      ({ user }) => {
        localStorage.setItem('user', JSON.stringify(user));
        localStorage.setItem('uid', String(user.id));
        localStorage.setItem('language', 'en');
      },
      { user: login.result.data },
    );
    const adminPage = await adminContext.newPage();
    await adminPage.goto(gatewayURL + '/system-settings/billing/group-pricing');
    const imageText = adminPage.getByRole('checkbox', { name: /^Image display · (Text|文本)$/ });
    try {
      await imageText.waitFor({ timeout: 15000 });
    } catch (error) {
      await adminPage.screenshot({ path: resolve('.local/platform-admin-error.png') });
      console.log(
        JSON.stringify({
          stage: 'admin-ui',
          url: adminPage.url(),
          text: (await adminPage.locator('body').innerText()).slice(0, 2000),
        }),
      );
      throw error;
    }
    assert.equal(
      await adminPage
        .getByRole('checkbox', { name: /^Image display · (Image|图片|图像)$/ })
        .isChecked(),
      true,
    );
    assert.equal(
      await adminPage
        .getByRole('combobox', { name: /^(Default group|默认分组) · (Image|图片|图像)$/ })
        .inputValue(),
      'image',
    );
    const savePlatform = adminPage.getByRole('button', {
      name: /^(Save platform configuration|保存平台接入配置)$/,
    });
    const saveAndWait = async () => {
      const response = adminPage.waitForResponse(
        (r) => r.url() === gatewayURL + '/api/option/' && r.request().method() === 'PUT',
      );
      await savePlatform.click();
      assert.equal((await (await response).json()).success, true);
    };
    await imageText.check();
    await saveAndWait();
    let persisted = (await api(gatewayURL, '/api/option/', undefined, adminHeaders)).result.data;
    assert(
      JSON.parse(
        persisted.find((o: any) => o.key === 'PlatformIntegration').value,
      ).groups.image.includes('text'),
    );
    await imageText.uncheck();
    await saveAndWait();
    persisted = (await api(gatewayURL, '/api/option/', undefined, adminHeaders)).result.data;
    assert(
      !JSON.parse(
        persisted.find((o: any) => o.key === 'PlatformIntegration').value,
      ).groups.image.includes('text'),
    );
    await adminPage.mouse.move(1400, 1000);
    await adminPage.screenshot({ path: resolve('.local/platform-admin-capabilities.png') });
  } finally {
    await adminBrowser.close();
  }
  launch('canvas', canvasBinary, [], {
    ADDRESS: '127.0.0.1:' + canvasPort,
    DATABASE_URL: `postgresql:///${dbName}?host=/tmp&user=${process.env.USER ?? 'dlow'}&sslmode=disable`,
    NEWAPI_BASE_URL: gatewayURL,
    SESSION_SECRET: randomBytes(32).toString('hex'),
    DLOW_CANVAS_PUBLIC_URL: canvasURL,
    DLOW_CANVAS_EXCHANGE_SECRET: secret,
    STORAGE_PATH: join(directory, 'files'),
    WEB_DIR: canvasWeb,
  });
  await ready(canvasURL + '/api/health');
  const electronEnv = { ...process.env, DLOW_PET_DATA_DIR: join(directory, 'desktop') };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  const packageIndex = process.argv.indexOf('--packaged');
  const executable =
    packageIndex >= 0 ? resolve(process.argv[packageIndex + 1]) : require('electron');
  const electronChild = launch(
    'electron',
    executable,
    [...(packageIndex >= 0 ? [] : [desktop]), '--remote-debugging-port=' + debugPort],
    electronEnv,
  );
  await ready('http://127.0.0.1:' + debugPort + '/json/version');
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + debugPort);
  const context = browser.contexts()[0];
  let page = context.pages().find((p) => p.url().startsWith('dlow://app/'));
  if (!page) page = await context.waitForEvent('page');
  await page.waitForFunction(
    () => !!(window as any).dlowDesktop && !!document.querySelector('button'),
  );
  const invoke = (name: string, args: Record<string, unknown> = {}) =>
    page!.evaluate(({ name, args }) => (window as any).dlowDesktop.invoke(name, args), {
      name,
      args,
    });
  await invoke('account_login', {
    baseUrl: gatewayURL,
    username: 'platformfixture',
    password: accountPassword,
  });
  let snapshot = await invoke('get_snapshot');
  assert.equal(snapshot.account.agentConnection.status, 'ready');
  assert.equal(snapshot.settings.modelProviders.length, 1);
  assert.equal(snapshot.settings.modelProviders[0].name, 'Universal key');
  assert.equal(snapshot.settings.modelProviders[0].accountGroup, '@universal');
  assert.deepEqual(
    snapshot.settings.modelProviders[0].models.map((m: any) => m.id),
    ['gpt-6.1-sol'],
  );
  await page.locator('.sidebar').getByRole('button', { name: '创作', exact: true }).click();
  const connectionDeadline = Date.now() + 45000;
  let creative = context.pages().find((p) => p.url().startsWith(canvasURL));
  while (!creative && Date.now() < connectionDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    creative = context.pages().find((p) => p.url().startsWith(canvasURL));
  }
  assert(creative, 'Clicking Create did not establish the Canvas view');
  await creative.waitForFunction(
    () => typeof (window as any).dlowCanvasTools === 'function',
    undefined,
    { timeout: 30000 },
  );
  assert.equal((await invoke('canvas_state')).connected, true);
  await creative.waitForFunction(
    () => document.body.innerText.includes('gpt-image-2.6'),
    undefined,
    { timeout: 30000 },
  );
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await creative.waitForFunction(() => document.documentElement.classList.contains('dark'));
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await creative.waitForFunction(() => !document.documentElement.classList.contains('dark'));
  assert.equal(
    await creative.locator('header.sticky').count(),
    0,
    'Desktop embedding must hide the duplicate site header',
  );
  for (const [label, route] of [
    ['视频', '/video'],
    ['画布', '/canvas'],
    ['素材', '/assets'],
    ['生图', '/image'],
  ]) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await creative.waitForURL((url) => url.pathname === route);
    if (route === '/canvas') {
      await creative.getByRole('button', { name: '新建画布', exact: true }).first().click();
      await creative.waitForURL((url) => url.pathname.startsWith('/canvas/'));
      await creative.reload();
      await creative.waitForFunction(() => typeof window.dlowCanvasTools === 'function');
      assert.equal(await creative.getByRole('button', { name: 'Agent', exact: true }).count(), 0);
    }
    assert.equal(
      await creative.locator('header.sticky').count(),
      0,
      'Internal navigation must preserve desktop presentation on ' + route,
    );
  }
  const canvasSession = await creative.evaluate(async () => {
    const r = await fetch('/api/auth/me');
    return r.json();
  });
  assert.equal(canvasSession.data.newapi_user_id, snapshot.account.user.id);
  await page.locator('.sidebar').getByRole('button', { name: '对话', exact: true }).click();
  await invoke('send_message', {
    sessionId: snapshot.activeSessionId,
    requestId: randomUUID(),
    message:
      'Use the connected Canvas creative tools to generate one verification image, wait for its actual completion, and bring the PNG back to this conversation.',
  });
  const end = Date.now() + 120000;
  for (;;) {
    if (fixtureError) throw fixtureError;
    snapshot = await invoke('get_snapshot');
    if (snapshot.run && !['running', 'starting'].includes(snapshot.run.status)) break;
    if (Date.now() > end) throw Error('Canvas task timed out');
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(snapshot.run.status, 'completed', snapshot.run.error);
  assert.equal(imageCalls, 1);
  assert.equal(snapshot.assets.filter((a: any) => a.kind === 'artifact').length, 1);
  const asset = snapshot.assets.find((a: any) => a.kind === 'artifact');
  assert.equal(asset.extension, 'png');
  assert(asset.size > 0);
  assert(!JSON.stringify(snapshot).includes('ai_canvas_session='));
  assert(!JSON.stringify(snapshot).includes('fixture-upstream-key'));
  await page.screenshot({ path: resolve('.local/platform-native-conversation.png') });
  await page.locator('.sidebar').getByRole('button', { name: '创作', exact: true }).click();
  await creative.screenshot({ path: resolve('.local/platform-native-canvas.png') });
  await invoke('account_logout');
  assert.equal((await invoke('canvas_state')).connected, false);
  await invoke('quit_app').catch(() => {});
  const quitDeadline = Date.now() + 10000;
  while (electronChild.exitCode === null && Date.now() < quitDeadline)
    await new Promise((r) => setTimeout(r, 50));
  assert.equal(electronChild.exitCode, 0, 'The isolated Electron instance did not quit cleanly');
  const report = {
    passed: true,
    modelResponses: 'explicit local fixtures',
    checks: [
      'admin-capability-form-and-group-identity',
      'real-NewAPI-account-auth',
      'account-authorized-capability-directory',
      'no-image-supplier-in-chat',
      'single-use-proof-key-backchannel-login',
      'Canvas-httpOnly-session',
      'automatic-image-binding',
      'one-click-create-auto-login',
      'dedicated-native-view',
      'embedded-navigation',
      'image-video-canvas-assets-modes',
      'Pi-Canvas-generation-tool',
      'real-image-storage',
      'actual-PNG-artifact-import',
      'logout-clears-Canvas',
    ],
    providerCalls,
    imageCalls,
  };
  writeFileSync(resolve('.local/platform-native-result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error('Private fixture logs: ' + directory);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  for (const child of children.reverse()) if (child.exitCode === null) child.kill('SIGTERM');
  provider.closeAllConnections();
  await new Promise<void>((r) => provider.close(() => r()));
  await new Promise((r) => setTimeout(r, 500));
  if (dbCreated)
    try {
      execFileSync('dropdb', ['--force', dbName]);
    } catch {}
  if (!process.exitCode)
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
