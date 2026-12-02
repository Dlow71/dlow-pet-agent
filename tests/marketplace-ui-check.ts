/** Renderer-only explicit fixtures. Installation and runtime behavior are tested by the native Host probes. */
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';
const now = Date.now();
const state: any = { settings: { provider: { model: '', baseUrl: 'https://example.invalid/v1', hasApiKey: false }, language: 'en', petSize: 160, activeSkin: 'dlow.white-bear', capabilities: { local: true, browser: false, office: false, computer: false } }, sessions: [{ id: 'ui-fixture', isDraft: true, title: '', messages: [], createdAt: now, updatedAt: now }], activeSessionId: 'ui-fixture', workspaces: [], reminders: [], assets: [], approvals: [], skills: [], run: null, runtime: { state: 'stopped' }, account: { status: 'signed_out', baseUrl: 'https://example.invalid', display: { kind: 'QUOTA', symbol: '', rate: 1 }, subscriptions: [] } };
const calls: any[] = [], installed: any[] = [];
const item = { id: 'fixture', name: 'fixture-pi-package', version: '1.0.0', description: 'Explicit renderer fixture', source: 'curated:fixture', category: 'Planning', enabled: true, compatibility: 'desktop-full', permissions: ['Account-level JavaScript execution'], diagnostics: ['Lifecycle scripts are never executed'], changelog: '1.0.0 fixture', resources: { extensions: ['index.js'], skills: [], prompts: [] }, disabled: [] as string[] };
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method, args: any) => {
  calls.push({ method, args });
  if (method === 'get_snapshot') return state;
  if (['lease', 'get_transcript', 'editor_text', 'refresh_skills'].includes(method)) return method === 'get_transcript' ? [] : null;
  if (method === 'list_commands') return { commands: [{ name: 'review', source: 'prompt', description: 'Review a change' }] };
  if (method === 'mcp_config') return [];
  if (method === 'mcp_status') return { servers: [], diagnostics: '' };
  if (method === 'marketplace') {
    if (args.source === 'bad.tgz') throw Error('Package checksum mismatch');
    if (args.action === 'install') installed.push(structuredClone(item));
    if (args.action === 'resource') installed[0].disabled = args.value ? [] : [args.resource];
    if (args.action === 'toggle') installed[0].enabled = args.value;
    if (args.action === 'uninstall') installed.splice(0);
    return { packages: [item], installed, diagnostic: '', curatedUrl: '' };
  }
  throw Error('Unexpected marketplace UI fixture method: ' + method);
});
const resources = resolve('apps/desktop/resources'), metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({ executablePath: join(resources, 'browser-runtime', metadata.executable), headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' }); page.setDefaultTimeout(8000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message)); page.on('dialog', dialog => dialog.accept());
  await page.goto(await service.open()); await page.getByRole('button', { name: 'Plugins', exact: true }).click();
  await page.getByRole('heading', { name: 'Build your own toolkit.', exact: true }).waitFor();
  assert.equal(await page.locator('.marketplace-tabs button').count(), 4);
  await page.getByRole('checkbox', { name: 'Search npm community' }).check(); await page.getByRole('textbox', { name: 'Search plugins' }).fill('fixture'); await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('button', { name: 'Install plugin', exact: true }).click(); await page.getByRole('button', { name: 'Installed plugins', exact: true }).click(); await page.getByRole('button', { name: 'Uninstall', exact: true }).waitFor();
  assert(calls.some(c => c.method === 'marketplace' && c.args.action === 'install' && c.args.confirmed === true)); assert(calls.some(c => c.method === 'marketplace' && c.args.online === true && c.args.query === 'fixture'));
  await page.getByText('Package resources', { exact: true }).click(); await page.locator('.marketplace-resource input').click(); await page.waitForFunction(() => !document.querySelector<HTMLInputElement>('.marketplace-resource input')!.checked);
  await page.getByRole('button', { name: 'Disable', exact: true }).click(); await page.getByRole('button', { name: 'Enable', exact: true }).waitFor();
  await page.getByText('Changelog', { exact: true }).click(); await page.getByText('1.0.0 fixture', { exact: true }).waitFor();
  await mkdir(resolve('.local/m3-evidence'), { recursive: true }); await page.screenshot({ path: resolve('.local/m3-evidence/marketplace-en.png') });
  await page.getByRole('button', { name: 'MCP services', exact: true }).click(); await page.getByRole('heading', { name: 'MCP services', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Skills and prompts', exact: true }).click(); await page.getByRole('heading', { name: 'Prompt templates', exact: true }).waitFor(); await page.getByText('/review', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Use prompt', exact: true }).click(); await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor(); assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), '/review ');
  state.settings.language = 'zh'; await page.reload(); await page.getByRole('button', { name: '插件广场', exact: true }).click(); await page.getByRole('heading', { name: '打造你的专属工具箱。', exact: true }).waitFor(); assert.equal(await page.getByRole('button', { name: 'Discover plugins', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '搜索', exact: true }).count(), 1); assert.equal(await page.getByRole('button', { name: 'Search', exact: true }).count(), 0);
  await page.getByText('导入本地包', { exact: true }).click(); await page.getByRole('textbox', { name: '文件夹、.tgz 路径或 npm:包名', exact: true }).fill('bad.tgz'); await page.getByRole('button', { name: '导入', exact: true }).click(); await page.getByText('包校验值不匹配', { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: resolve('.local/m3-evidence/marketplace-zh-narrow.png') });
  assert(await page.locator('.marketplace-panel').evaluate(el => el.scrollWidth <= el.clientWidth + 1)); assert.deepEqual(errors, []);
  console.log('Marketplace UI passed: four sections, consent, granular controls, search, MCP, prompts, English and Chinese narrow layout');
} finally { await browser.close(); await service.close(); }
