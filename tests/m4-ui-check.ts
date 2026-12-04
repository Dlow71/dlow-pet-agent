/** Explicit renderer fixtures; the real Host/Runtime and native-window path are tested separately. */
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';
import { openMoreTools } from './helpers/navigation.ts';
const now = Date.now(), calls: any[] = [];
const tools = ['coding', 'office', 'browser', 'canvas', 'mcp', 'codemode', 'subagent', 'extension'].map((category, i) => ({ id: 'tool-' + i, role: 'tool', text: category === 'codemode' ? 'actual script output' : 'Saved tool output', createdAt: now, status: 'committed', tool: { category, name: category === 'mcp' ? 'mcp__demo__add' : category, source: category === 'mcp' ? 'demo' : category === 'extension' ? 'review-package' : undefined, ...(category === 'codemode' ? { script: 'text(await tools.mcp__demo__add({a:19,b:23}));' } : {}), callId: 'call-' + i, status: 'completed', durationMs: 40 } }));
const state: any = { settings: { provider: { model: 'fixture', baseUrl: 'https://example.invalid/v1', hasApiKey: true }, language: 'en', petSize: 160, activeSkin: 'dlow.white-bear', capabilities: { local: true, browser: false, office: false, computer: false } }, sessions: [{ id: 'source-session', title: 'Renderer fixture', messages: [{ id: 'user', entryId: 'native-user', role: 'user', text: 'Review this project.', createdAt: now, status: 'committed' }, ...tools, { id: 'assistant', entryId: 'native-assistant', role: 'assistant', text: 'Review complete.', createdAt: now, status: 'committed' }], createdAt: now, updatedAt: now }], activeSessionId: 'source-session', workspaces: [], reminders: [], assets: [], approvals: [], skills: [], run: null, runtime: { state: 'ready' }, engine: { sdkVersion: '1.6.1', extensionCount: 11, toolCount: 23, mcpServerCount: 2, mcpToolCount: 7 }, modelProxyActive: true, account: { status: 'signed_out', baseUrl: 'https://example.invalid', display: { kind: 'QUOTA', symbol: '', rate: 1 }, subscriptions: [] } };
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method, args: any) => {
  calls.push({ method, args });
  if (method === 'get_snapshot') return state;
  if (method === 'list_commands') return { commands: [] };
  if (method === 'mcp_status') return { servers: [], diagnostics: '' };
  if (method === 'session_fork') { assert.equal(args.sessionId, 'source-session'); assert.equal(args.entryId, 'native-assistant'); state.sessions.push({ ...state.sessions[0], id: 'fork-session', title: 'Forked renderer fixture' }); state.activeSessionId = 'fork-session'; return { sessionId: 'fork-session' }; }
  if (['lease', 'get_transcript', 'editor_text', 'refresh_skills'].includes(method)) return method === 'get_transcript' ? [] : null;
  throw Error('Unexpected M4 fixture method: ' + method);
});
const resources = resolve('apps/desktop/resources'), metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({ executablePath: join(resources, 'browser-runtime', metadata.executable), headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' }); page.setDefaultTimeout(8000);
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(await service.open()); await page.locator('.tool-group > summary').click();
  for (const category of ['coding', 'office', 'browser', 'canvas', 'mcp', 'codemode', 'subagent', 'extension']) assert.equal(await page.locator(`.tool-category[data-category="${category}"]`).count(), 1);
  await page.getByText('demo', { exact: true }).waitFor(); await page.getByText('review-package', { exact: true }).waitFor();
  const codemode = page.locator('.tool-step').filter({ has: page.locator('[data-category="codemode"]') });
  await codemode.locator(':scope > summary').click();
  assert.equal(await codemode.locator('.tool-script').getAttribute('open'), null);
  await codemode.getByText('Script', { exact: true }).click(); await codemode.getByText('text(await tools.mcp__demo__add({a:19,b:23}));', { exact: true }).waitFor(); await codemode.getByText('actual script output', { exact: true }).last().waitFor();
  await openMoreTools(page); await page.locator('.engine-status > summary').click(); const engine = page.locator('.engine-status-popover');
  await engine.getByText('1.6.1', { exact: true }).waitFor(); await engine.getByText('Key isolation active', { exact: true }).waitFor();
  assert.deepEqual(await engine.locator('dd').allTextContents(), ['1.6.1', 'Key isolation active', '11', '2', '7', '23']);
  await engine.getByRole('button', { name: 'Refresh engine status' }).click(); assert(calls.some(c => c.method === 'mcp_status'));
  await mkdir(resolve('.local/m4-evidence'), { recursive: true }); await page.screenshot({ path: resolve('.local/m4-evidence/tool-categories-en.png') });
  await page.locator('.engine-status > summary').click(); await page.getByRole('button', { name: 'More tools', exact: true }).click(); await page.locator('.message-assistant').getByRole('button', { name: 'Fork from here', exact: true }).click();
  await page.getByText('Forked renderer fixture', { exact: true }).first().waitFor(); assert(calls.some(c => c.method === 'session_fork' && c.args.entryId === 'native-assistant'));
  state.settings.language = 'zh'; state.run = { id: 'busy-run', sessionId: 'fork-session', status: 'running' }; await page.reload();
  assert(await page.locator('.message-assistant').getByRole('button', { name: '从此处分叉', exact: true }).isDisabled());
  await page.locator('.tool-group > summary').click(); for (const label of ['内置编码工具', '协作子代理', 'Codemode 脚本']) await page.getByText(label, { exact: true }).waitFor();
  assert((await page.locator('[data-category="extension"]').innerText()).includes('扩展工具'));
  await page.setViewportSize({ width: 390, height: 844 }); await openMoreTools(page); await page.locator('.engine-status > summary').click(); await page.getByText('密钥隔离已启用', { exact: true }).waitFor();
  assert(await page.getByRole('button', { name: '刷新引擎状态', exact: true }).isDisabled());
  const box = await page.locator('.engine-status-popover').boundingBox(); assert(box && box.x >= 0 && box.x + box.width <= 391);
  await page.screenshot({ path: resolve('.local/m4-evidence/tool-categories-zh-narrow.png') }); assert.deepEqual(errors, []);
  console.log('M4 UI verified: eight tool categories, MCP/package badges, expandable Codemode script/output, native entry Fork command, live engine counts, busy guards, English/Chinese narrow layout');
} finally { await browser.close(); await service.close(); }
