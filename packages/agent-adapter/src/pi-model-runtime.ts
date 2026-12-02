import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import type { StreamFn } from '@earendil-works/pi-agent-core';

function proxyUrl(value: unknown) {
  const url = new URL(String(value));
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.search || url.hash ||
    !/^\/proxy\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(url.pathname)) throw new Error('Invalid Host model proxy');
  return url.href;
}

/** The only credential accepted here is an ephemeral, loopback-only Host proxy token. */
export async function createPiModelRuntime(input: Record<string, unknown>) {
  if ('apiKey' in input || 'accessToken' in input) throw new Error('Host credentials are forbidden in Runtime');
  const url = new URL(proxyUrl(input.proxyBaseUrl));
  const proxyToken = String(input.proxyToken ?? '');
  if (!/^[0-9a-f]{64}$/.test(proxyToken)) throw new Error('Invalid Host proxy token');
  const provider = (input.provider ?? {}) as Record<string, any>;
  const api = provider.api === 'anthropic-messages' ? 'anthropic-messages' : provider.api === 'openai-responses' ? 'openai-responses' : 'openai-completions';
  const maxTokens = Math.min(65536, Math.max(256, Number(provider.maxTokens) || 8192));
  const thinking = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(provider.reasoning) ? provider.reasoning : undefined;
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(), modelsPath: null,
    allowModelNetwork: false, refreshOnCreate: false,
  });
  modelRuntime.registerProvider('dlow-host', {
    baseUrl: url.href.replace(/\/$/, ''), api, apiKey: proxyToken,
    models: [{
      id: String(input.model), name: String(input.model), api,
      reasoning: !!thinking, input: provider.vision ? ['text', 'image'] : ['text'],
      contextWindow: Math.min(2000000, Math.max(maxTokens, Number(provider.contextWindow) || 131072)),
      maxTokens, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      samplingParams: { ...(thinking ? {} : { temperature: provider.temperature }), maxTokens },
      compat: { supportsStore: false, supportsDeveloperRole: false, supportsUsageInStreaming: true,
        maxTokensField: provider.maxTokensField === 'max_completion_tokens' ? 'max_completion_tokens' : 'max_tokens' },
    }],
  });
  if (input.extraProviders !== undefined && !Array.isArray(input.extraProviders)) throw new Error('Invalid extra model providers');
  const seen = new Set(['dlow-host']);
  for (const extra of (input.extraProviders ?? []) as Record<string, any>[]) {
    if (!extra || /"(?:apiKey|apiKeys|accessToken)"\s*:/.test(JSON.stringify(extra))) throw new Error('Host credentials are forbidden in Runtime');
    if (typeof extra.providerId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(extra.providerId) || seen.has(extra.providerId)) throw new Error('Invalid extra provider identity');
    seen.add(extra.providerId);
    if (!['anthropic-messages', 'openai-responses', 'openai-completions'].includes(extra.api) || !Array.isArray(extra.models) || extra.models.length > 500) throw new Error('Invalid extra provider models');
    modelRuntime.registerProvider(extra.providerId, { baseUrl: proxyUrl(extra.proxyBaseUrl), api: extra.api, apiKey: proxyToken,
      models: extra.models.map((m: Record<string, any>) => {
        if (typeof m.id !== 'string' || !m.id || m.id.length > 300) throw new Error('Invalid extra model');
        const budget = Math.min(65536, Math.max(256, Number(m.maxTokens) || 8192));
        return { id: m.id, name: String(m.name ?? m.id), api: extra.api, reasoning: !!m.reasoning && m.reasoning !== 'off', input: m.vision ? ['text', 'image'] : ['text'],
          maxTokens: budget, contextWindow: Math.min(2000000, Math.max(budget, Number(m.contextWindow) || 131072)),
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          compat: { supportsStore: false, supportsDeveloperRole: false, supportsUsageInStreaming: true, maxTokensField: m.maxTokensField === 'max_completion_tokens' ? 'max_completion_tokens' : 'max_tokens' } };
      }),
    });
  }
  const model = modelRuntime.getModel('dlow-host', String(input.model));
  if (!model) throw new Error('Host proxy model registration failed');
  const providerStream: StreamFn = (selected, context, options) => modelRuntime.streamSimple(selected, context, options);
  const usageModel = { ...model, baseUrl: typeof provider.baseUrl === 'string' ? provider.baseUrl : model.baseUrl };
  return { modelRuntime, provider, api, maxTokens, thinking, model, usageModel, providerStream };
}
