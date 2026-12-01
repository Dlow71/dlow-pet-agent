import { Agent } from '@earendil-works/pi-agent-core';
import type { Model } from '@earendil-works/pi-ai';
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions';
import { streamSimple as streamResponses } from '@earendil-works/pi-ai/api/openai-responses';
import { streamSimple as streamAnthropic } from '@earendil-works/pi-ai/api/anthropic-messages';

// Main and temporary conversations use precisely the same provider compatibility settings.
export function createProviderTransport(input: Record<string, unknown>) {
  const provider = (input.provider ?? {}) as Record<string, any>;
  const api = provider.api === 'anthropic-messages' ? 'anthropic-messages' : provider.api === 'openai-responses' ? 'openai-responses' : 'openai-completions';
  const maxTokens = Math.min(65536, Math.max(256, Number(provider.maxTokens) || 8192));
  const thinking = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(provider.reasoning) ? provider.reasoning : undefined;
  const model: Model<'openai-completions' | 'openai-responses' | 'anthropic-messages'> = {
    id: String(input.model), name: String(input.model), api, provider: 'dlow-compatible',
    baseUrl: api === 'anthropic-messages' ? String(input.baseUrl).replace(/\/v1\/?$/, '') : String(input.baseUrl),
    reasoning: !!thinking, input: provider.vision ? ['text', 'image'] : ['text'],
    contextWindow: Math.min(2000000, Math.max(maxTokens, Number(provider.contextWindow) || 131072)),
    maxTokens, cost: {input:0,output:0,cacheRead:0,cacheWrite:0},
    compat: {supportsStore:false,supportsDeveloperRole:false,supportsUsageInStreaming:true,
      maxTokensField:provider.maxTokensField === 'max_completion_tokens' ? 'max_completion_tokens' : 'max_tokens'},
  };
  const apiKey = String(input.apiKey);
  const providerStream: NonNullable<ConstructorParameters<typeof Agent>[0]>['streamFn'] = (selected,context,options) =>
    (api === 'anthropic-messages' ? streamAnthropic : api === 'openai-responses' ? streamResponses : streamSimple)(selected as never,context,{
      ...options,apiKey,maxTokens:options?.maxTokens ?? maxTokens,reasoning:options?.reasoning ?? thinking,
      temperature:thinking ? undefined : provider.temperature,maxRetryDelayMs:3000,
    });
  return {provider,api,maxTokens,thinking,model,providerStream};
}
