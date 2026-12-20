import type {
  ModelConfiguration,
  ModelProvider,
  ProviderSettings,
  ReasoningLevel,
  Settings,
} from '@dlow-pet/contracts';
import {
  providerLabel,
  providerService,
  providerGroupName,
} from '../../../packages/contracts/src/model-catalog.ts';
import { ACTIVE_REASONING_LEVELS, activeReasoningLevels } from '../../../packages/contracts/src/model-rules.ts';
export {
  providerLabel,
  providerService,
  providerGroupName,
  providerServices,
} from '../../../packages/contracts/src/model-catalog.ts';

export const REASONING_LEVELS: ReasoningLevel[] = [...ACTIVE_REASONING_LEVELS];
export const PROVIDER_PRESETS = [
  {
    id: 'dlowapi',
    name: 'DLOWAPI',
    baseUrl: 'https://www.dlowapi.me/v1',
    api: 'openai-completions',
    detail: 'Your models, one connection.',
    featured: true,
  },
  {
    id: 'custom',
    name: 'Custom provider',
    baseUrl: '',
    api: 'openai-completions',
    detail: 'Connect any compatible service.',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    api: 'openai-responses',
    detail: 'OpenAI Responses API',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    api: 'anthropic-messages',
    detail: 'Anthropic Messages API',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    api: 'openai-completions',
    detail: 'OpenAI-compatible API',
  },
  {
    id: 'local',
    name: 'Local service',
    baseUrl: 'http://127.0.0.1:11434/v1',
    api: 'openai-completions',
    detail: 'Ollama or a local endpoint.',
  },
] as const;

export function modelConfiguration(provider: ProviderSettings): ModelConfiguration {
  const {
    configurationMode, overrides,
    model,
    maxTokens = 8192,
    contextWindow = 131072,
    reasoning = 'high',
    reasoningLevels,
    temperature,
    vision = false,
    autoCompact = true,
    maxTokensField = 'max_tokens',
  } = provider;
  return {
    id: model,
    configurationMode, overrides,
    maxTokens,
    contextWindow,
    reasoning,
    reasoningLevels,
    temperature,
    vision,
    autoCompact,
    maxTokensField,
  };
}

export function getModelProviders(settings: Settings): ModelProvider[] {
  if (settings.modelProviders?.length) return settings.modelProviders;
  const p = settings.provider;
  return [
    {
      id: 'legacy',
      name: p.baseUrl.includes('dlowapi.me') ? 'DLOWAPI' : 'Custom provider',
      enabled: true,
      baseUrl: p.baseUrl,
      api: p.api ?? 'openai-completions',
      keyStorage: p.keyStorage ?? 'system',
      hasApiKey: p.hasApiKey,
      models: [modelConfiguration(p)],
    },
  ];
}

export function selectProviderModel(
  provider: ModelProvider,
  model: ModelConfiguration,
): ProviderSettings {
  const { id, name: _name, ...configuration } = model;
  return {
    ...configuration,
    providerId: provider.id,
    providerName: providerLabel(provider),
    serviceId: providerService(provider).id,
    serviceName: providerService(provider).name,
    groupName: providerGroupName(provider),
    enabled: provider.enabled,
    baseUrl: provider.baseUrl,
    api: provider.api,
    keyStorage: provider.keyStorage,
    hasApiKey: provider.hasApiKey,
    model: id,
  };
}

export function reasoningLevels(provider: ProviderSettings): ReasoningLevel[] {
  const selected = provider.reasoningLevels;
  return activeReasoningLevels(selected);
}
