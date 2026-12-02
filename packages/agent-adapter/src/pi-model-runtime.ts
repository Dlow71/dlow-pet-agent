import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import type { StreamFn } from '@earendil-works/pi-agent-core';

/** The only credential accepted here is an ephemeral, loopback-only Host proxy token. */
export async function createPiModelRuntime(input: Record<string, unknown>) {
  if ('apiKey' in input || 'accessToken' in input) throw new Error('Host credentials are forbidden in Runtime');
  const url = new URL(String(input.proxyBaseUrl));
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !/^\/proxy\/[0-9a-f-]+$/.test(url.pathname))
    throw new Error('Invalid Host model proxy');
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
  const model = modelRuntime.getModel('dlow-host', String(input.model));
  if (!model) throw new Error('Host proxy model registration failed');
  const providerStream: StreamFn = (selected, context, options) => modelRuntime.streamSimple(selected, context, options);
  const usageModel = { ...model, baseUrl: typeof provider.baseUrl === 'string' ? provider.baseUrl : model.baseUrl };
  return { modelRuntime, provider, api, maxTokens, thinking, model, usageModel, providerStream };
}
