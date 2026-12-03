import { afterEach, expect, test } from 'bun:test';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ModelProxy } from '../apps/desktop/electron/model-proxy';
import { resolveModelCompat } from '../packages/agent-adapter/src/pi-model-runtime';
import { RuntimeClient } from './helpers/runtime-client';
import { createDlowCacheExtension, type CacheTelemetryState } from '../packages/agent-adapter/src/extensions/dlow-cache';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function client(): RuntimeClient {
  const directory = mkdtempSync(join(tmpdir(), 'dlow-cache-test-'));
  const runtime = new RuntimeClient(directory);
  cleanups.push(async () => {
    await runtime.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return runtime;
}

async function upstream(handler: (req: IncomingMessage, body: any, res: ServerResponse) => void) {
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    handler(req, body, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
}

function sendCompletionsReply(res: ServerResponse, text: string, usage?: Record<string, unknown>) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  res.write(
    `data: ${JSON.stringify({
      id: 'fixture-cache',
      object: 'chat.completion.chunk',
      created: 1700000000,
      model: 'gpt-6.1-sol',
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    })}\n\n`,
  );
  res.write(
    `data: ${JSON.stringify({
      id: 'fixture-cache',
      object: 'chat.completion.chunk',
      created: 1700000000,
      model: 'gpt-6.1-sol',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      ...(usage ? { usage } : {}),
    })}\n\n`,
  );
  res.end('data: [DONE]\n\n');
}

test('resolveModelCompat enables prompt caching and session affinity for New API / OpenAI / OpenRouter while disabling strict non-OpenAI hosts', () => {
  const newApi = resolveModelCompat({
    api: 'openai-completions',
    modelId: 'gpt-6.1-sol',
    upstreamBaseUrl: 'https://www.dlowapi.me/v1',
  });
  expect(newApi.promptCacheKeyMode).toBe('enabled');
  expect(newApi.sendSessionAffinityHeaders).toBe(true);
  expect(newApi.sessionAffinityFormat).toBe('openai');

  const openRouter = resolveModelCompat({
    api: 'openai-completions',
    modelId: 'openai/gpt-6.1-sol',
    upstreamBaseUrl: 'https://openrouter.ai/api/v1',
  });
  expect(openRouter.promptCacheKeyMode).toBe('enabled');
  expect(openRouter.sessionAffinityFormat).toBe('openrouter');

  const mistral = resolveModelCompat({
    api: 'openai-completions',
    modelId: 'mistral-large-latest',
    upstreamBaseUrl: 'https://api.mistral.ai/v1',
  });
  expect(mistral.promptCacheKeyMode).toBe('disabled');
  expect(mistral.sendSessionAffinityHeaders).toBe(false);

  const responses = resolveModelCompat({
    api: 'openai-responses',
    modelId: 'gpt-6.1-sol',
    upstreamBaseUrl: 'https://www.dlowapi.me/v1',
  });
  expect(responses.promptCacheKeyMode).toBe('enabled');
  expect(responses.supportsDeveloperRole).toBe(true);
  expect(responses.supportsExplicitPromptCacheMode).toBe(true);
  expect(responses.supportsMidConvoSystemMessages).toBe(true);
  expect(responses.supportsMidConvoEffort).toBe(true);
});

test('ModelProxy forwards safe session-affinity headers and blocks credentials or malformed values', async () => {
  let receivedHeaders: Record<string, string | string[] | undefined> = {};
  const origin = await upstream((req, _body, res) => {
    receivedHeaders = req.headers;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: ok\n\n');
  });
  const proxy = new ModelProxy();
  cleanups.push(() => proxy.close());
  const route = await proxy.register({ baseUrl: origin, api: 'openai-completions', apiKey: 'secret-upstream-key' });
  const response = await fetch(route.proxyBaseUrl + '/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${route.proxyToken}`,
      'content-type': 'application/json',
      session_id: 'sess-1234',
      'session-id': 'sess-1234',
      'x-session-id': 'sess-1234',
      'x-session-affinity': 'sess-1234',
      'x-client-request-id': 'secret-upstream-key',
    },
    body: JSON.stringify({ model: 'gpt-6.1-sol', stream: true }),
  });
  expect(response.status).toBe(200);
  await response.text();
  expect(receivedHeaders['session_id']).toBe('sess-1234');
  expect(receivedHeaders['session-id']).toBe('sess-1234');
  expect(receivedHeaders['x-session-id']).toBe('sess-1234');
  expect(receivedHeaders['x-session-affinity']).toBe('sess-1234');
  // Must never echo upstream credentials via affinity headers.
  expect(receivedHeaders['x-client-request-id']).toBeUndefined();
});

test('multi-turn Pi session keeps byte-identical system prompt and tools, sends prompt_cache_key + affinity headers, and reports /cache stats', async () => {
  const seen: { body: any; headers: Record<string, string | string[] | undefined> }[] = [];
  const baseUrl = await upstream((req, body, res) => {
    seen.push({ body, headers: req.headers });
    const turn = seen.length;
    sendCompletionsReply(res, `Turn ${turn} reply.`, {
      prompt_tokens: 4000 + turn * 20,
      completion_tokens: 12,
      total_tokens: 4012 + turn * 20,
      prompt_tokens_details: { cached_tokens: turn === 1 ? 0 : 3840 },
    });
  });

  const runtime = client();
  const sessionId = randomUUID();
  const submit = async (message: string) => {
    const requestId = randomUUID();
    await runtime.request('submit', {
      sessionId,
      requestId,
      message,
      hostCredential: 'cache-fixture-secret',
      baseUrl,
      model: 'gpt-6.1-sol',
      provider: { api: 'openai-completions', contextWindow: 131072, maxTokens: 4096 },
    });
    await runtime.until(() =>
      runtime.events.some(e => e.runId === requestId && ['run.completed', 'run.failed'].includes(e.type)),
    );
    expect(runtime.events.filter(e => e.runId === requestId && e.type === 'run.failed')).toEqual([]);
  };

  await submit('First message.');
  // Wait > 1.1s to prove second-granularity timestamps no longer mutate the system prompt prefix.
  await new Promise(resolve => setTimeout(resolve, 1100));
  await submit('Second message.');

  expect(seen).toHaveLength(2);
  expect(seen[0].body.prompt_cache_key).toBe(sessionId);
  expect(seen[1].body.prompt_cache_key).toBe(sessionId);
  expect(seen[0].headers['x-session-affinity']).toBe(sessionId);
  expect(seen[1].headers['x-session-affinity']).toBe(sessionId);
  expect(seen[0].body.messages[0]).toEqual(seen[1].body.messages[0]);
  expect(seen[0].body.tools).toEqual(seen[1].body.tools);

  await submit('/cache');
  const notify = runtime.events.find(
    e => e.type === 'extension.notify' && String(e.payload?.message ?? '').includes('Prompt Cache'),
  );
  expect(notify).toBeDefined();
  expect(notify!.payload.message).toContain('Prompt Cache (2 reqs)');
  expect(notify!.payload.message).toContain('Prefix drift events: 0');
}, 20000);

test('dlow-cache automatically strips prompt_cache_key after an endpoint explicitly rejects it with HTTP 400', async () => {
  const seenKeys: (string | undefined)[] = [];
  const baseUrl = await upstream((_req, body, res) => {
    seenKeys.push(body.prompt_cache_key);
    if (body.prompt_cache_key) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Unknown parameter: prompt_cache_key is not supported' } }));
      return;
    }
    sendCompletionsReply(res, 'Recovered without prompt_cache_key.');
  });

  const runtime = client();
  const sessionId = randomUUID();
  const submit = async (message: string) => {
    const requestId = randomUUID();
    await runtime.request('submit', {
      sessionId,
      requestId,
      message,
      hostCredential: 'strict-gateway-secret',
      baseUrl,
      model: 'custom-strict-model',
      provider: { api: 'openai-completions', contextWindow: 32000, maxTokens: 2048 },
    });
    await runtime.until(() =>
      runtime.events.some(e => e.runId === requestId && ['run.completed', 'run.failed'].includes(e.type)),
    );
    return runtime.events.find(e => e.runId === requestId && ['run.completed', 'run.failed'].includes(e.type))?.type;
  };

  expect(await submit('First attempt.')).toBe('run.failed');
  expect(await submit('Second attempt.')).toBe('run.completed');
  expect(seenKeys[0]).toBe(sessionId);
  expect(seenKeys[1]).toBeUndefined();
}, 20000);

test('Pi native tools/rules sections, CLAUDE.md discovery with workspace boundary, and transient 429 auto-retry all work natively', async () => {
  const outer = mkdtempSync(join(tmpdir(), 'dlow-native-pi-outer-'));
  const inner = join(outer, 'project');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(inner, { recursive: true });
  writeFileSync(join(outer, 'AGENTS.md'), 'OUTER_PARENT_SECRET_RULE');
  writeFileSync(join(inner, 'CLAUDE.md'), 'INNER_CLAUDE_PROJECT_RULE');
  cleanups.push(() => rmSync(outer, { recursive: true, force: true }));

  let calls = 0;
  let capturedSystem = '';
  const baseUrl = await upstream((_req, body, res) => {
    calls++;
    capturedSystem = String(body.messages?.[0]?.content ?? '');
    if (calls === 1) {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
      res.end(JSON.stringify({ error: { message: 'Rate limit exceeded, please retry' } }));
      return;
    }
    sendCompletionsReply(res, 'Recovered after transient 429.');
  });

  const runtime = client();
  const sessionId = randomUUID();
  const requestId = randomUUID();
  await runtime.request('submit', {
    sessionId,
    requestId,
    message: 'Check workspace rules.',
    hostCredential: 'native-pi-fixture-secret',
    baseUrl,
    model: 'gpt-6.1-sol',
    provider: { api: 'openai-completions', contextWindow: 131072, maxTokens: 4096 },
    workspace: { id: 'ws-native', name: 'project', root: inner, commands: false },
  });
  await runtime.until(
    () => runtime.events.some(e => e.runId === requestId && ['run.completed', 'run.failed'].includes(e.type)),
    20000,
  );

  expect(runtime.events.find(e => e.runId === requestId && e.type === 'run.completed')).toBeDefined();
  expect(calls).toBe(2);
  expect(runtime.events.some(e => e.type === 'extension.working' && String(e.payload?.message ?? '').includes('Retrying'))).toBe(true);
  // Pi native sections preserved alongside DLOWAPI addendum
  expect(capturedSystem).toContain('<rules>');
  expect(capturedSystem).toContain('Use read to examine files');
  expect(capturedSystem).toContain('- read: Read file contents');
  expect(capturedSystem).toContain('<addendum>');
  expect(capturedSystem).toContain('You are DLOWAPI');
  // Native CLAUDE.md inside workspace is loaded; parent outside workspace is blocked in default mode
  expect(capturedSystem).toContain('INNER_CLAUDE_PROJECT_RULE');
  expect(capturedSystem).not.toContain('OUTER_PARENT_SECRET_RULE');
}, 25000);

test('cache extension respects absent keys and isolates rejected fields when providers change', async () => {
  const state: CacheTelemetryState = {
    endpointKey: randomUUID(), requests: 0, totalInputTokens: 0, totalCacheReadTokens: 0,
    totalCacheWriteTokens: 0, lastInputTokens: 0, lastCacheReadTokens: 0,
    lastCacheWriteTokens: 0, prefixChanges: 0,
  };
  const handlers = new Map<string, (...args: any[]) => any>();
  const extension = createDlowCacheExtension(state);
  await extension.factory({ on: (name: string, handler: any) => handlers.set(name, handler), registerCommand() {} } as any);
  const context = (provider: string) => ({ model: { api: 'openai-completions', baseUrl: `http://127.0.0.1:1/proxy/${provider}`, id: 'fixture' } });
  const request = (payload: any, provider = 'a') => handlers.get('before_provider_request')!({ payload }, context(provider)) ?? payload;
  const base = { model: 'fixture', messages: [{ role: 'system', content: 'Stable prompt.' }] };
  expect(request(base).prompt_cache_key).toBeUndefined();
  const cached = { ...base, prompt_cache_key: 'session-cache-key' };
  expect(request(cached).prompt_cache_key).toBe('session-cache-key');
  handlers.get('message_end')!({ message: { role: 'assistant', stopReason: 'error', errorMessage: '400 Unknown parameter: prompt_cache_key' } }, context('a'));
  expect(request(cached).prompt_cache_key).toBeUndefined();
  expect(state.lastPromptCacheKey).toBeUndefined();
  expect(request(cached, 'b').prompt_cache_key).toBe('session-cache-key');
  expect(request(cached, 'a').prompt_cache_key).toBeUndefined();
  expect(request({ ...base, prompt_cache_key: 'x'.repeat(100) }, 'b').prompt_cache_key.length).toBeLessThanOrEqual(64);
});

test('context discovery refreshes project instructions and loads an enabled local cwd', async () => {
  const outer = mkdtempSync(join(tmpdir(), 'dlow-context-boundary-'));
  const project = join(outer, 'project');
  mkdirSync(project);
  writeFileSync(join(outer, 'AGENTS.md'), 'OUTSIDE_CONTEXT_MUST_NOT_REACH_MODEL');
  writeFileSync(join(project, 'AGENTS.md'), 'INITIAL_PROJECT_INSTRUCTIONS');
  cleanups.push(() => rmSync(outer, { recursive: true, force: true }));

  const seen: any[] = [];
  const baseUrl = await upstream((_req, body, res) => {
    seen.push(body);
    sendCompletionsReply(res, 'Context checked.');
  });
  const runtime = client();
  const sessionId = randomUUID();
  const submit = async (scope: Record<string, unknown>) => {
    const requestId = randomUUID();
    await runtime.request('submit', {
      sessionId, requestId, message: 'Follow current project instructions.',
      hostCredential: 'context-fixture-secret', baseUrl, model: 'fixture',
      capabilities: { local: true, subagents: false }, ...scope,
    });
    await runtime.until(() => runtime.events.some(e => e.runId === requestId && ['run.completed', 'run.failed'].includes(e.type)));
    expect(runtime.events.filter(e => e.runId === requestId && e.type === 'run.failed')).toEqual([]);
    return String(seen.at(-1).messages[0].content);
  };
  const scope = { workspace: { root: project, name: 'Project', commands: false } };
  expect(await submit(scope)).not.toContain('OUTSIDE_CONTEXT_MUST_NOT_REACH_MODEL');
  writeFileSync(join(project, 'AGENTS.md'), 'UPDATED_PROJECT_INSTRUCTIONS');
  expect(await submit(scope)).toContain('UPDATED_PROJECT_INSTRUCTIONS');
  writeFileSync(join(project, 'AGENTS.md'), 'LATEST_PROJECT_INSTRUCTIONS');
  expect(await submit(scope)).toContain('LATEST_PROJECT_INSTRUCTIONS');
  expect(await submit({ execution: { cwd: project, commands: false, installDir: project, skillDirs: [] } }))
    .toContain('LATEST_PROJECT_INSTRUCTIONS');
  expect(await submit({ execution: { cwd: project, commands: false, installDir: project, skillDirs: [] }, capabilities: { local: false, subagents: false } }))
    .not.toContain('LATEST_PROJECT_INSTRUCTIONS');
  expect(await submit({ ...scope, accessMode: 'full' })).toContain('OUTSIDE_CONTEXT_MUST_NOT_REACH_MODEL');
}, 25000);

test('transient retries are bounded and cancellation during backoff prevents another model request', async () => {
  let calls = 0;
  const baseUrl = await upstream((_req, _body, res) => {
    calls++;
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Service unavailable' } }));
  });
  const runtime = client();
  const submit = async () => {
    const requestId = randomUUID();
    await runtime.request('submit', {
      sessionId: randomUUID(), requestId, message: 'Retry only within the task budget.',
      hostCredential: 'bounded-retry-secret', baseUrl, model: 'fixture',
      capabilities: { local: false, subagents: false },
    });
    return requestId;
  };
  const failed = await submit();
  await runtime.until(() => runtime.events.some(e => e.runId === failed && e.type === 'run.failed'));
  expect(calls).toBe(3);
  expect(runtime.events.filter(e => e.runId === failed && e.type === 'extension.working' && String(e.payload.message).includes('Retrying'))).toHaveLength(2);
  const cancelled = await submit();
  await runtime.until(() => runtime.events.some(e => e.runId === cancelled && e.type === 'extension.working' && String(e.payload.message).includes('Retrying')));
  await runtime.request('cancel', { runId: cancelled });
  await runtime.until(() => runtime.events.some(e => e.runId === cancelled && e.type === 'run.cancelled'));
  await new Promise(resolve => setTimeout(resolve, 1000));
  expect(calls).toBe(4);
  expect(runtime.events.some(e => e.runId === cancelled && e.type === 'run.completed')).toBe(false);
}, 20000);
