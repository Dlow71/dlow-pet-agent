import release from '../data/model-rules.json' with { type: 'json' };
import type { ModelApi, ModelConfiguration, ModelParameters, ModelProvider } from './index';

export const MODEL_RULES_REVISION = release.revision;
export const MODEL_PARAMETER_KEYS = [
  'contextWindow',
  'maxTokens',
  'reasoning',
  'reasoningLevels',
  'temperature',
  'vision',
  'autoCompact',
  'maxTokensField',
] as const;
export const isReasoningOff = (value: string) =>
  ['off', 'disabled', 'none', 'false', 'no', 'nothink', 'no-think', 'no_think'].includes(
    value.toLowerCase(),
  );
export const ACTIVE_REASONING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export function activeReasoningLevels(levels: readonly string[] = ACTIVE_REASONING_LEVELS): string[] {
  return levels.filter(level => !isReasoningOff(level));
}
/** Prefer high; binary thinking models keep their protocol's enabled value. */
export function defaultReasoning(levels: readonly string[] = ACTIVE_REASONING_LEVELS): string {
  const active = activeReasoningLevels(levels);
  return active.includes('high') ? 'high' : active.find(level => runtimeReasoning(level) === 'high')
    ?? active.at(-1) ?? levels[0] ?? 'off';
}
/** Migrate disabled thinking while retaining models that cannot reason at all. */
export function normalizeModelReasoning<T extends ModelParameters & { overrides?: Partial<ModelParameters> }>(model: T): T {
  const active = activeReasoningLevels(model.reasoningLevels);
  const levels = model.reasoningLevels && active.length ? active : model.reasoningLevels;
  const reasoning = !model.reasoning || isReasoningOff(model.reasoning)
    ? defaultReasoning(levels) : model.reasoning;
  const overrides = model.overrides;
  const patch = overrides && {
    ...overrides,
    ...(overrides.reasoning != null && isReasoningOff(overrides.reasoning) ? { reasoning } : {}),
    ...(overrides.reasoningLevels ? { reasoningLevels: levels } : {}),
  };
  if (reasoning === model.reasoning && JSON.stringify(levels) === JSON.stringify(model.reasoningLevels)
      && JSON.stringify(patch) === JSON.stringify(overrides)) return model;
  return { ...model, reasoning, ...(levels ? { reasoningLevels: levels } : {}), ...(patch ? { overrides: patch } : {}) };
}
export function runtimeReasoning(value?: string): string | undefined {
  if (!value || isReasoningOff(value)) return undefined;
  return ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value) ? value : 'high';
}
const apiTypes: Record<ModelApi, string> = {
  'openai-completions': 'openai-chat-completions',
  'openai-responses': 'openai-responses',
  'anthropic-messages': 'anthropic-messages',
};
function overlay(base: any, patch: any): any {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const result = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key))
      throw new Error('Invalid model rule');
    if (value !== undefined) result[key] = overlay(base?.[key], value);
  }
  return result;
}
const matchers = new Map<string, RegExp>();
function matches(pattern: unknown, value: string) {
  if (pattern == null) return true;
  const source = String(pattern);
  let regex = matchers.get(source);
  if (!regex) {
    regex = new RegExp(`^(?:${source})$`, 'i');
    matchers.set(source, regex);
  }
  return regex.test(value);
}
const inheritedCache = new Map<string, { config: any; matched: boolean }>();
export function normalizeModelBaseUrl(value: string) {
  const url = new URL(value);
  return url.href.replace(/\/+$/, '');
}
export function resolveModelRules(input: {
  modelId: string;
  api: ModelApi;
  baseUrl: string;
  templateId?: string;
}) {
  const rules = release.config.modelConfigRules;
  let config: any = {};
  let matched = false;
  const baseUrl = normalizeModelBaseUrl(input.baseUrl);
  const key = JSON.stringify([input.modelId, input.api, baseUrl, input.templateId]);
  const cached = inheritedCache.get(key);
  if (cached) {
    config = cached.config;
    matched = cached.matched;
  } else {
    for (const layer of [
      'modelRules',
      'modelApiRules',
      'providerSiteRules',
      'templateModelRules',
    ] as const) {
      const entries = rules[layer];
      for (const rule of entries as any[]) {
        if (rule.templateId && rule.templateId !== input.templateId) continue;
        if (rule.modelId && rule.modelId !== input.modelId) continue;
        if (
          !matches(rule.modelMatch, input.modelId) ||
          !matches(rule.apiTypeMatch, apiTypes[input.api]) ||
          !matches(rule.baseUrlMatch, baseUrl)
        )
          continue;
        config = overlay(config, rule.config);
        if ((rule.modelMatch && rule.modelMatch !== '.*') || rule.modelId) matched = true;
      }
    }
    if (inheritedCache.size >= 4096) inheritedCache.delete(inheritedCache.keys().next().value!);
    inheritedCache.set(key, { config, matched });
  }
  const spec = config.optionSpecs ?? {};
  const levels: string[] = [...(spec.reasoningLevel?.values ?? ['disabled'])];
  const context = config.properties?.contextWindow ?? 131072;
  const model: ModelConfiguration = {
    id: input.modelId,
    configurationMode: 'smart',
    contextWindow: context,
    maxTokens: Math.min(context, spec.maxOutputTokens?.max ?? 8192),
    reasoningLevels: levels,
    reasoning: defaultReasoning(levels),
    vision: config.properties?.inputFormat?.supportsImage === true,
    autoCompact: true,
    maxTokensField: spec.maxOutputTokens?.map?.includes('max_completion_tokens')
      ? 'max_completion_tokens'
      : 'max_tokens',
  };
  return {
    model,
    matched,
    enabled: config.enabled !== false,
    revision: MODEL_RULES_REVISION,
    optionMaps: {
      reasoningLevel: { map: spec.reasoningLevel?.map ?? '{}' },
      maxOutputTokens: {
        map:
          spec.maxOutputTokens?.map ??
          (input.api === 'openai-responses'
            ? '{"max_output_tokens": maxOutputTokens}'
            : '{"max_tokens": maxOutputTokens}'),
      },
    },
  };
}
export function resolveSmartModel(
  provider: Pick<ModelProvider, 'api' | 'baseUrl' | 'templateId'>,
  model: ModelConfiguration,
): ModelConfiguration {
  if (model.configurationMode !== 'smart') return normalizeModelReasoning(model);
  return normalizeModelReasoning({
    ...model,
    ...resolveModelRules({ ...provider, modelId: model.id }).model,
    ...model.overrides,
    overrides: model.overrides,
  });
}

/** Preserve only explicitly edited leaves so a changed model ID can inherit new defaults. */
export function editModelParameters(
  model: ModelConfiguration,
  changes: Partial<ModelParameters>,
): ModelConfiguration {
  const leaves = Object.fromEntries(
    Object.entries(changes).filter(([key]) => MODEL_PARAMETER_KEYS.includes(key as any)),
  );
  return {
    ...model,
    ...changes,
    ...(model.configurationMode === 'smart'
      ? { overrides: { ...model.overrides, ...leaves } }
      : {}),
  };
}
export const MODEL_PROVIDER_TEMPLATES = release.config.providerConfigRules.templateRules
  .filter(
    (rule: any) =>
      ['api-key', 'zhipu-coding-plan-api-key'].includes(rule.config.access?.type) &&
      Object.values(apiTypes).includes(rule.config.api?.type),
  )
  .map((rule: any) => ({
    id: rule.templateId,
    name: rule.templateNameMap['en-US'] ?? rule.templateId,
    baseUrl: rule.config.api.baseUrl as string,
    api: Object.entries(apiTypes).find(([, type]) => type === rule.config.api.type)![0] as ModelApi,
    models: (rule.config.builtinModelIds ?? []) as string[],
    detail: rule.config.api.type as string,
  }));
