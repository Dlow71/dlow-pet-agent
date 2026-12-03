/** 显式 Renderer fixtures；真实 Host/Runtime 行为另由 native probes 验证。 */
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';
const now = Date.now(), calls: any[] = [];
const skill = { id: 'learned-fixture', name: 'verified-learning', version: '1.0.0', description: 'Explicit fixture', learnedSummary: 'Reviewed project correction', pendingReview: true, mode: 'off', source: 'learned', path: 'SKILL.md' };
const state: any = { settings: { provider: { model: '', baseUrl: 'https://example.invalid/v1', hasApiKey: false }, language: 'en', petSize: 160, activeSkin: 'dlow.white-bear', capabilities: { local: true, browser: false, office: false, computer: false } }, sessions: [{ id: 'ui-fixture', isDraft: true, title: '', messages: [], createdAt: now, updatedAt: now }], activeSessionId: 'ui-fixture', workspaces: [], reminders: [], assets: [], approvals: [], skills: [skill], run: null, runtime: { state: 'stopped' }, automations: [{ id: 'automation-fixture', name: 'Daily verification', prompt: 'Read changes', scheduleType: 'daily', dailyTime: '09:00', timezone: 'Asia/Shanghai', enabled: true }], automationRuns: [], dueAutomations: [], account: { status: 'signed_out', baseUrl: 'https://example.invalid', display: { kind: 'QUOTA', symbol: '', rate: 1 }, subscriptions: [] } };
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method, args: any) => {
  calls.push({ method, args });
  if (method === 'get_snapshot') return state;
  if (['lease', 'editor_text', 'refresh_skills', 'run_automation_now', 'review_learned_skill'].includes(method)) return null;
  if (method === 'get_transcript') return [];
  if (method === 'list_commands') return { commands: [{ name: 'forge-plugin', source: 'extension' }] };
  if (method === 'skill_action') return { text: '---\nname: verified-learning\ndescription: Explicit renderer fixture\n---\nFULL_REVIEW_CONTENT' };
  if (method === 'resolve_approval') { state.approvals = []; return null; }
  if (method === 'mcp_config') return [];
  if (method === 'mcp_status') return { servers: [], diagnostics: '' };
  if (method === 'marketplace') return { packages: [], installed: [], diagnostic: '', curatedUrl: '' };
  throw Error('Unexpected M5 renderer method: ' + method);
});
const resources = resolve('apps/desktop/resources'), metadata = JSON.parse(await readFile(join(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({ executablePath: join(resources, 'browser-runtime', metadata.executable), headless: true });
const page = await browser.newPage({ reducedMotion: 'reduce' }); page.setDefaultTimeout(8000);
try {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  const url = await service.open(); await mkdir(resolve('.local/m5-evidence'), { recursive: true });
  for (const language of ['en', 'zh']) for (const width of [1280, 390]) {
    const zh = language === 'zh'; state.settings.language = language; state.approvals = [];
    await page.setViewportSize({ width, height: 900 });
    if (page.url() === 'about:blank') await page.goto(url); else await page.reload();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const navigate = async (name: string) => {
      const utilities = page.locator('.rail-utilities');
      await utilities.waitFor({ state: 'attached' });
      if (!await utilities.isVisible()) await page.locator('.sidebar-mobile-toggle').click();
      if (name === (zh ? '提醒' : 'Reminders')) {
        await utilities.getByRole('button', { name, exact: true }).click();
      } else {
        await utilities.getByRole('button', { name: zh ? '更多工具' : 'More tools', exact: true }).click();
        await page.locator('.sidebar-tools-popover').getByRole('button', { name, exact: true }).click();
      }
    };
    const checkWidth = async (selector: string) => assert(await page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1), selector + ' overflows at ' + language + '/' + width);
    await navigate(zh ? '提醒' : 'Reminders');
    await page.getByRole('navigation', { name: zh ? '提醒与自动任务' : 'Reminder sections' }).getByRole('button', { name: zh ? '定时自动任务' : 'Automations', exact: true }).click();
    await button(zh ? '立即试跑' : 'Run Now').click();
    assert(calls.some(c => c.method === 'run_automation_now' && c.args.id === 'automation-fixture'));
    await checkWidth('.automations-panel'); await page.screenshot({ path: resolve(`.local/m5-evidence/automations-${language}-${width}.png`) });
    await navigate(zh ? '插件广场' : 'Plugins');
    await button(zh ? '技能与提示词' : 'Skills and prompts').click();
    const approve = button(zh ? '批准自动启用' : 'Approve automatic use'); assert(await approve.isDisabled());
    await button(zh ? '预览全文' : 'Preview full text').click();
    await page.getByRole('dialog').getByText('FULL_REVIEW_CONTENT', { exact: false }).waitFor();
    await checkWidth('.skill-preview'); await page.getByRole('dialog').getByRole('button', { name: zh ? '关闭' : 'Close', exact: true }).click();
    assert(await approve.isEnabled()); await approve.click();
    assert(calls.some(c => c.method === 'review_learned_skill' && c.args.decision === 'approve_auto'));
    await checkWidth('.marketplace-panel'); await page.screenshot({ path: resolve(`.local/m5-evidence/learned-${language}-${width}.png`) });
    await button(zh ? 'AI 现场造插件' : 'Forge with AI').click();
    assert.equal(await page.locator('.chat-layout textarea').inputValue(), '/forge-plugin ');
    state.approvals = [{ id: 'plugin-approval', capability: 'plugins', summary: 'number-plugin 1.0.0', once: true, plugin: { name: 'number-plugin', version: '1.0.0', compatibility: 'desktop-full', permissions: ['Account-level JavaScript execution'], files: ['package.json', 'index.js', 'skills/' + 'long-resource-name-'.repeat(12) + 'SKILL.md'], preview: 'export default pi => { /* ' + 'code'.repeat(150) + ' */ };' } }];
    await page.reload(); await page.locator('.approval-package').waitFor();
    await page.getByText(zh ? '审阅插件文件与代码' : 'Review plugin files and code', { exact: true }).waitFor();
    assert((await page.locator('.approval-package').textContent())?.includes('index.js'));
    await checkWidth('.approval-card'); await checkWidth('.approval-body'); await checkWidth('.approval-package');
    await page.screenshot({ path: resolve(`.local/m5-evidence/forge-approval-${language}-${width}.png`) });
    await button(zh ? '允许本次操作' : 'Allow this action').click();
    assert(calls.some(c => c.method === 'resolve_approval' && c.args.allow === true));
  }
  assert.deepEqual(errors, []);
  console.log('M5 UI passed: English/Chinese at 1280px/390px, Run Now, full-text review before approval, Forge prefill and detailed plugin consent; no overflow or page errors');
} catch (error) {
  console.error(await page.locator('body').innerText());
  await page.screenshot({ path: resolve('.local/m5-evidence/m5-ui-failure.png') });
  throw error;
} finally { await browser.close(); await service.close(); }
