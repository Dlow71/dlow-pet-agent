// Run the unmodified pinned SDK in its own process, without desktop extensions.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [resources, cwd, agentDir, baseUrl, prompt] = process.argv.slice(2);
assert.equal(new URL(baseUrl).hostname, '127.0.0.1');
const sdk = (name) =>
  import(
    pathToFileURL(join(resources, 'node_modules', '@earendil-works', name, 'dist/index.js')).href
  );
const { createAgentSession, SettingsManager, SessionManager, ModelRuntime, DefaultResourceLoader } =
  await sdk('pi-coding-agent');
const { InMemoryCredentialStore } = await sdk('pi-ai');
const modelRuntime = await ModelRuntime.create({
  credentials: new InMemoryCredentialStore(),
  modelsPath: null,
  allowModelNetwork: false,
  refreshOnCreate: false,
});
modelRuntime.registerProvider('fixture', {
  baseUrl,
  api: 'openai-completions',
  apiKey: randomUUID(),
  models: [
    {
      id: 'fixture-model',
      name: 'fixture-model',
      reasoning: true,
      input: ['text'],
      contextWindow: 131072,
      maxTokens: 4096,
      samplingParams: { maxTokens: 4096 },
      compat: { maxTokensField: 'max_tokens' },
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
  ],
});
const settingsManager = SettingsManager.inMemory();
const resourceLoader = new DefaultResourceLoader({
  agentDir,
  cwd,
  settingsManager,
  noExtensions: true,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
});
await resourceLoader.reload();
const { session } = await createAgentSession({
  cwd,
  agentDir,
  modelRuntime,
  model: modelRuntime.getModel('fixture', 'fixture-model'),
  settingsManager,
  resourceLoader,
  sessionManager: SessionManager.inMemory(cwd),
  thinkingLevel: 'high',
  tools: [
    'ls',
    'find',
    'grep',
    'read',
    'write',
    'edit',
    process.platform === 'win32' ? 'powershell' : 'bash',
  ],
});
try {
  await session.prompt(prompt);
  const results = session.agent.state.messages.filter((m) => m.role === 'toolResult');
  assert.equal(session.agent.state.messages.at(-1)?.stopReason, 'stop');
  process.stdout.write(JSON.stringify(results.map((m) => [m.toolName, m.isError])));
} finally {
  session.dispose();
}
