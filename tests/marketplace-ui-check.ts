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
  if (method === 'list_commands') return { commands: [{ name: 'plan', source: 'extension', plugin: true, description: 'Plan first' }, { name: 'skill:plugin-forge', source: 'skill', plugin: true, description: 'Forge a plugin' }, { name: 'review', source: 'prompt', description: 'Review a change' }] };
  if (method === 'mcp_config') return [];
  if (method === 'mcp_status') return { servers: [], diagnostics: '' };
  if (method === 'marketplace') {
    if (args.source === 'bad.tgz') throw Error('Package checksum mismatch');
    if (args.action === 'install') installed.push(structuredClone(item));
    if (args.action === 'resource') installed[0].disabled = args.value ? [] : [args.resource];
    if (args.action === 'toggle') installed[0].enabled = args.value;
    if (args.action === 'uninstall') installed.splice(0);
    return { packages: [item, ...['dlow-plan-mode', 'dlow-git-checkpoint', 'dlow-expert-panel', 'dlow-skill-learner', 'dlow-plugin-forge'].map((name, index) => ({ ...item, id: name, name, category: index % 2 ? 'Development' : 'Planning', description: index % 2 ? 'Review each change and keep a recoverable starting point.' : 'Plan the steps, review the result, and decide what happens next.' }))], installed, diagnostic: '', curatedUrl: '' };
  }
  throw Error('Unexpected marketplace UI fixture method: ' + method);
});
const resources = resolve('apps/desktop/resources'), metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({ executablePath: join(resources, 'browser-runtime', metadata.executable), headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' }); page.setDefaultTimeout(8000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message)); page.on('dialog', dialog => dialog.accept());
  await page.goto(await service.open()); await page.getByRole('button', { name: 'More tools', exact: true }).click();
  await page.getByRole('button', { name: 'Plugins', exact: true }).click();
  await page.getByRole('heading', { name: 'Give your ideas more possibilities.', exact: true }).waitFor();
  assert.equal(await page.locator('.marketplace-tabs button').count(), 4);
  await page.getByRole('checkbox', { name: 'Search npm community' }).check(); await page.getByRole('textbox', { name: 'Search plugins' }).fill('fixture'); await page.getByRole('button', { name: 'Search', exact: true }).click();
  // Repeated install actions and tab selection must not inherit the filled primary CTA.
  assert.equal(await page.locator('.marketplace-tabs .primary, .marketplace-card-footer .primary').count(), 0);
  await page.getByRole('heading', { name: 'Plan mode', exact: true }).waitFor();
  await page.getByText('dlow-plan-mode', { exact: true }).waitFor();
  const fixtureCard = page.locator('.marketplace-discovery-card').filter({ hasText: 'fixture-pi-package' });
  const validateVisuals = async () => {
    const metrics = await page.locator('.marketplace-panel').evaluate(element => {
      const luminance = (value: string) => {
        const channels = value.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
        return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
      };
      const ratio = (a: string, b: string) => { const values = [luminance(a), luminance(b)].sort((a, b) => b - a); return (values[0] + .05) / (values[1] + .05); };
      const primary = getComputedStyle(element.querySelector('.page-heading .primary')!);
      const install = getComputedStyle(element.querySelector('.marketplace-card-footer .button')!);
      const rows = [...element.querySelectorAll('.marketplace-discovery-card')].map(card => ({ top: card.getBoundingClientRect().top, bottom: card.querySelector('footer button')!.getBoundingClientRect().bottom }));
      return { primary: ratio(primary.color, primary.backgroundColor), install: ratio(install.color, install.backgroundColor), installColor: install.color, installBackground: install.backgroundColor, gradient: primary.backgroundImage, rows, overflow: element.scrollWidth > element.clientWidth };
    });
    assert(metrics.primary >= 4.5 && metrics.install >= 4.5, JSON.stringify(metrics));
    assert.equal(metrics.gradient, 'none'); assert.equal(metrics.overflow, false);
    for (const row of metrics.rows) assert(metrics.rows.filter(other => Math.abs(other.top - row.top) < 1).every(other => Math.abs(other.bottom - row.bottom) < 1), 'Install buttons align within each card row');
  };
  await mkdir(resolve('.local/m3-evidence'), { recursive: true });
  for (const palette of ['blue', 'monochrome']) for (const dark of [false, true]) {
    await page.evaluate(({ palette, dark }) => { document.documentElement.dataset.palette = palette; document.documentElement.classList.toggle('dark', dark); }, { palette, dark });
    await page.waitForTimeout(200); // Let theme-dependent button transitions settle before measuring contrast.
    await validateVisuals();
    await page.screenshot({ path: resolve(`.local/m3-evidence/marketplace-${palette}-${dark ? 'dark' : 'light'}.png`) });
  }
  await page.evaluate(() => { document.documentElement.dataset.palette = 'blue'; document.documentElement.classList.remove('dark'); });
  await fixtureCard.getByRole('button', { name: 'Install plugin', exact: true }).click(); await fixtureCard.getByRole('button', { name: 'Installed', exact: true }).waitFor();
  assert(await fixtureCard.getByRole('button', { name: 'Installed', exact: true }).isDisabled());
  await page.getByRole('button', { name: 'Installed plugins', exact: true }).click(); await page.getByRole('button', { name: 'Uninstall', exact: true }).waitFor();
  assert(calls.some(c => c.method === 'marketplace' && c.args.action === 'install' && c.args.confirmed === true)); assert(calls.some(c => c.method === 'marketplace' && c.args.online === true && c.args.query === 'fixture'));
  await page.getByText('Package resources', { exact: true }).click(); await page.locator('.marketplace-resource input').click(); await page.waitForFunction(() => !document.querySelector<HTMLInputElement>('.marketplace-resource input')!.checked);
  await page.getByRole('button', { name: 'Disable', exact: true }).click(); await page.getByRole('button', { name: 'Enable', exact: true }).waitFor();
  await page.getByText('Changelog', { exact: true }).click(); await page.getByText('1.0.0 fixture', { exact: true }).waitFor();
  await mkdir(resolve('.local/m3-evidence'), { recursive: true }); await page.screenshot({ path: resolve('.local/m3-evidence/marketplace-en.png') });
  await page.getByRole('button', { name: 'MCP services', exact: true }).click(); await page.getByRole('heading', { name: 'MCP services', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Skills and prompts', exact: true }).click(); await page.getByRole('heading', { name: 'Prompt templates', exact: true }).waitFor(); await page.getByText('/review', { exact: true }).waitFor();
  await page.getByText('/plan', { exact: true }).waitFor();
  await page.getByText('/skill:plugin-forge', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Use command', exact: true }).count(), 1);
  await page.getByRole('button', { name: 'Use prompt', exact: true }).click(); await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor(); assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), '/review ');
  state.settings.language = 'zh'; await page.reload(); await page.getByRole('button', { name: '更多工具', exact: true }).click(); await page.getByRole('button', { name: '插件广场', exact: true }).click(); await page.getByRole('heading', { name: '让想法，多一些可能。', exact: true }).waitFor(); assert.equal(await page.getByRole('button', { name: 'Discover plugins', exact: true }).count(), 0);
  await page.getByRole('heading', { name: '计划模式', exact: true }).waitFor();
  await page.setViewportSize({ width: 940, height: 800 });
  await page.evaluate(() => document.documentElement.style.setProperty('--ui-font-size', '18px'));
  await validateVisuals();
  await page.screenshot({ path: resolve('.local/m3-evidence/marketplace-zh-940.png') });
  await page.evaluate(() => document.documentElement.style.setProperty('--ui-font-size', '15px'));
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await page.getByRole('button', { name: '搜索', exact: true }).count(), 1); assert.equal(await page.getByRole('button', { name: 'Search', exact: true }).count(), 0);
  await page.getByText('导入本地包', { exact: true }).click(); await page.getByRole('textbox', { name: '文件夹、.tgz 路径或 npm:包名', exact: true }).fill('bad.tgz'); await page.getByRole('button', { name: '导入', exact: true }).click(); await page.getByText('包校验值不匹配', { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: resolve('.local/m3-evidence/marketplace-zh-narrow.png') });
  assert(await page.locator('.marketplace-panel').evaluate(el => el.scrollWidth <= el.clientWidth + 1)); assert.deepEqual(errors, []);
  console.log('Marketplace UI passed: four sections, consent, granular controls, search, MCP, prompts, English and Chinese narrow layout');
} finally { await browser.close(); await service.close(); }
