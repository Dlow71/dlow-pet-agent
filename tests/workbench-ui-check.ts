/** Browser contract fixture: SDK tool-call fields must render through the vendored Pi Web client. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from '../packages/agent-adapter/src/workbench-server.ts';

const resources = resolve(process.env.DLOW_PET_RESOURCE_DIR || 'apps/desktop/src-tauri/resources');
const now = Date.now();
const id = 'a9e94c26-8e1b-481d-ab46-bc6839fb4b47';
const raw = [
  { role: 'user', content: [{ type: 'text', text: 'UI protocol fixture' }], timestamp: now },
  {
    role: 'assistant',
    content: [
      {
        type: 'toolCall',
        id: 'fixture-call',
        name: 'create_office',
        arguments: { format: 'docx', outputName: 'fixture.docx' },
      },
    ],
    timestamp: now,
    stopReason: 'toolUse',
  },
  {
    role: 'toolResult',
    toolCallId: 'fixture-call',
    toolName: 'create_office',
    content: [{ type: 'text', text: 'Fixture tool receipt' }],
    isError: false,
    timestamp: now,
  },
  {
    role: 'assistant',
    content: [{ type: 'text', text: 'Fixture completed' }],
    timestamp: now,
    stopReason: 'stop',
  },
];
const state = {
  settings: {
    provider: { baseUrl: 'https://example.com/v1', model: 'fixture', hasApiKey: false },
    petSize: 160,
    reducedMotion: true,
    language: 'en',
    activeSkin: 'dlow.white-bear',
    capabilities: { office: true, browser: true },
  },
  sessions: [
    {
      id,
      title: 'UI protocol fixture',
      createdAt: now,
      updatedAt: now,
      messages: [
        {
          id: 'fixture-user',
          role: 'user',
          text: 'UI protocol fixture',
          createdAt: now,
          status: 'complete',
        },
      ],
    },
  ],
  activeSessionId: id,
  workspaces: [],
  runtime: { state: 'ready' },
  run: null,
  assets: [],
  approvals: [],
  reminders: [],
  account: {
    status: 'signed_out',
    baseUrl: 'https://example.com',
    display: { kind: 'QUOTA', symbol: '', rate: 1 },
    subscriptions: [],
  },
};
const service = new WorkbenchServer(resolve(resources, 'web'), async (method) => {
  if (method === 'get_snapshot') return state;
  if (method === 'get_transcript') return raw;
  if (method === 'lease') return {};
  throw new Error(`Unexpected UI command: ${method}`);
});
const url = await service.open();
const metadata = JSON.parse(await readFile(resolve(resources, 'browser-runtime.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: resolve(resources, 'browser-runtime', metadata.executable),
  headless: true,
  chromiumSandbox: true,
});
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  page.setDefaultTimeout(7000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400)
      errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
  });
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.getByText('Fixture completed', { exact: true }).waitFor();
  assert.equal(await page.getByText('create_office', { exact: true }).count(), 1);
  await page.locator('textarea').fill('#session');
  await page.waitForLoadState('networkidle');
  await page.locator('textarea').fill('!test');
  assert.equal(await page.getByText('Shell', { exact: true }).count(), 0);
  assert(!page.url().includes('#'));
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({ passed: true, sdkToolCallsRendered: true, hostManagedComposer: true }),
  );
} finally {
  await browser.close();
  await service.close();
}
