import type {
  Settings,
  ModelConfiguration,
  ModelProvider,
  ProviderSettings,
} from '../../../packages/contracts/src/index';
import { assert, id, modelUrl, text } from './util';
import { Store } from './store';
import { Credentials, credentialBinding } from './credentials';
import {
  providerLabel,
  providerGroupName,
  providerService,
} from '../../../packages/contracts/src/model-catalog';

import { MODEL_PARAMETER_KEYS, normalizeModelReasoning, resolveSmartModel } from '../../../packages/contracts/src/model-rules';

const validLevel = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(value);
function model(m: any, provider?: ModelProvider): ModelConfiguration {
  assert(m.configurationMode == null || ['smart', 'manual'].includes(m.configurationMode), 'Invalid model configuration mode');
  if (m.overrides != null) assert(typeof m.overrides === 'object' && !Array.isArray(m.overrides) && Object.keys(m.overrides).every(key => MODEL_PARAMETER_KEYS.includes(key as any)), 'Invalid model overrides');
  if (provider) m = resolveSmartModel(provider, m);
  else m = normalizeModelReasoning(m);
  const output = m.maxTokens ?? 8192,
    context = m.contextWindow ?? 131072,
    reasoning = m.reasoning ?? 'high';
  assert(
    Number.isInteger(output) &&
      output >= 256 &&
      output <= 2000000 &&
      Number.isInteger(context) &&
      context >= 4096 &&
      context <= 10000000 &&
      output <= context,
    'Invalid model context or output token limit',
  );
  assert(validLevel(reasoning), 'Invalid reasoning level');
  if (m.reasoningLevels != null)
    assert(
      Array.isArray(m.reasoningLevels) &&
        m.reasoningLevels.length > 0 &&
        m.reasoningLevels.length <= 24 &&
        m.reasoningLevels.every(validLevel) && new Set(m.reasoningLevels).size === m.reasoningLevels.length &&
        m.reasoningLevels.includes(reasoning),
      'Select supported reasoning levels including the default level',
    );
  assert(
    m.temperature == null ||
      (typeof m.temperature === 'number' && m.temperature >= 0 && m.temperature <= 2),
    'Temperature must be between 0 and 2',
  );
  return {
    configurationMode: m.configurationMode,
    overrides: m.configurationMode === 'smart' ? m.overrides : undefined,
    id: text(m.id, 200, 'Model ID'),
    name: String(m.name || m.id).slice(0, 200),
    maxTokens: output,
    contextWindow: context,
    reasoning,
    reasoningLevels: m.reasoningLevels ?? undefined,
    temperature: m.temperature ?? null,
    vision: m.vision === true,
    autoCompact: m.autoCompact !== false,
    maxTokensField:
      m.maxTokensField === 'max_completion_tokens' ? 'max_completion_tokens' : 'max_tokens',
  };
}
const defaults: Settings = {
  accessMode: 'default',
  provider: {
    baseUrl: 'https://www.dlowapi.me/v1',
    model: 'gpt-6.1-sol',
    hasApiKey: false,
    keyStorage: 'system',
    api: 'openai-completions',
    maxTokens: 8192,
    contextWindow: 131072,
    reasoning: 'high',
    vision: false,
    autoCompact: true,
    maxTokensField: 'max_tokens',
  },
  petSize: 160,
  reducedMotion: false,
  language: 'zh',
  activeSkin: 'dlow.white-bear',
  capabilities: {
    office: true,
    browser: true,
    canvas: true,
    computer: false,
    local: true,
    subagents: true,
  },
};
export class SettingsStore {
  constructor(
    readonly store: Store,
    readonly credentials: Credentials,
  ) {}
  get(): Settings {
    const saved = JSON.parse(this.store.get('settings') ?? '{}');
    const s: Settings = {
      ...defaults,
      ...saved,
      provider: { ...defaults.provider, ...saved.provider },
      capabilities: { ...defaults.capabilities, ...saved.capabilities },
    };
    s.accessMode = s.accessMode === 'full' ? 'full' : 'default';
    if (!s.modelProviders?.length) {
      const p = s.provider;
      s.modelProviders = [
        {
          id: 'legacy',
          name: p.baseUrl.includes('dlowapi.me') ? 'DLOWAPI' : 'Custom provider',
          enabled: true,
          baseUrl: p.baseUrl,
          api: p.api!,
          keyStorage: p.keyStorage!,
          hasApiKey: p.hasApiKey,
          models: [model({ ...p, id: p.model })],
        },
      ];
      Object.assign(p, {
        providerId: 'legacy',
        providerName: s.modelProviders[0].name,
        enabled: true,
      });
    }
    const managed = new Set<string>(JSON.parse(this.store.get('newapi-managed-providers') ?? '[]'));
    const account = this.store.get('newapi-managed-account');
    for (const p of s.modelProviders) {
      // Metadata-only migration: preserve every route ID, endpoint and key slot.
      if (!p.service && managed.has(p.id) && account && /^[a-f0-9]{64}$/.test(account)) {
        p.service = {
          id: `${account.slice(0, 8)}-${account.slice(8, 12)}-${account.slice(12, 16)}-${account.slice(16, 20)}-${account.slice(20, 32)}`,
          name: 'DLOWAPI',
          source: 'account',
        };
        p.name = p.name.replace(/^DLOWAPI\s*·\s*/, '') || 'Default group';
      }
      p.hasApiKey = this.credentials.configured(p.baseUrl, p.keyStorage, p.hasApiKey, p.id);
    }
    for (const p of s.modelProviders) p.models = p.models.map(m => resolveSmartModel(p, m));
    const activeModel = s.modelProviders.find(p => p.id === s.provider.providerId)?.models.find(m => m.id === s.provider.model);
    if (activeModel) {
      const { id: _, name: __, ...parameters } = activeModel;
      Object.assign(s.provider, parameters);
    }
    const selected = s.modelProviders.find((p) => p.id === s.provider.providerId);
    if (selected)
      Object.assign(s.provider, {
        providerName: providerLabel(selected),
        serviceId: providerService(selected).id,
        serviceName: providerService(selected).name,
        groupName: providerGroupName(selected),
      });
    s.provider.hasApiKey =
      s.modelProviders.find((p) => p.id === s.provider.providerId)?.hasApiKey ?? false;
    return s;
  }
  async save(
    input: any,
    apiKey?: string,
    credentialProviderId?: string,
    apiKeys: Record<string, string> = {},
  ) {
    const previous = this.get();
    assert(input && input.provider, 'Invalid model settings');
    assert(
      Number.isInteger(input.petSize) && input.petSize >= 100 && input.petSize <= 200,
      'Pet size must be between 100 and 200',
    );
    assert(['zh', 'en'].includes(input.language), 'Unsupported language');
    const active = input.provider.providerId ?? 'legacy';
    const list = input.modelProviders ?? previous.modelProviders;
    assert(
      Array.isArray(list) && list.length > 0 && list.length <= 50,
      'Keep between 1 and 50 providers',
    );
    const seen = new Set<string>();
    const serviceNames = new Map<string, string>();
    const providers: ModelProvider[] = list.map((p: any) => {
      const pid = p.id === 'legacy' ? 'legacy' : id(p.id);
      assert(!seen.has(pid), 'Duplicate provider ID');
      seen.add(pid);
      const c = pid === active ? input.provider : p;
      const api = c.api ?? 'openai-completions',
        keyStorage = c.keyStorage ?? 'system';
      assert(
        ['openai-completions', 'openai-responses', 'anthropic-messages'].includes(api),
        'Unsupported model API',
      );
      assert(['system', 'local'].includes(keyStorage), 'Unsupported API key storage');
      assert(
        Array.isArray(p.models) && p.models.length <= 2000,
        'At most 2000 models per provider',
      );
      const models: ModelConfiguration[] = p.models.map((m: any) =>
        model(pid === active && m.id === c.model ? { ...c, id: c.model, name: m.name } : m, { ...p, baseUrl: modelUrl(c.baseUrl), api }),
      );
      if (pid === active && !models.some((m) => m.id === c.model))
        models.push(model({ ...c, id: c.model }, { ...p, baseUrl: modelUrl(c.baseUrl), api }));
      assert(new Set(models.map((m) => m.id)).size === models.length, 'Duplicate model ID');
      const service =
        p.service == null
          ? undefined
          : {
              id: p.service.id === 'legacy' ? 'legacy' : id(p.service.id),
              name: text(p.service.name, 100, 'Provider name'),
              ...(p.service.source === 'account' || p.service.source === 'manual'
                ? { source: p.service.source as 'account' | 'manual' }
                : {}),
            };
      const serviceId = service?.id ?? pid,
        serviceName = service?.name ?? p.name;
      assert(
        !serviceNames.has(serviceId) || serviceNames.get(serviceId) === serviceName,
        'Groups under one provider must share its name',
      );
      serviceNames.set(serviceId, serviceName);
      return {
        id: pid,
        ...(typeof p.templateId === 'string' ? { templateId: text(p.templateId, 100, 'Provider template') } : {}),
        name: text(p.name, 100, 'Provider name'),
        ...(service ? { service } : {}),
        ...(p.accountGroup == null
          ? {}
          : { accountGroup: text(p.accountGroup, 100, 'Account group') }),
        enabled: p.enabled !== false,
        baseUrl: modelUrl(c.baseUrl),
        api,
        keyStorage,
        hasApiKey: false,
        models,
      };
    });
    const selected = providers.find((p) => p.id === active);
    assert(selected, 'Select an existing provider before removing it');
    const keys = Object.fromEntries(
      Object.entries(apiKeys)
        .filter(([, v]) => typeof v === 'string' && v.trim())
        .map(([k, v]) => [k, v.trim()]),
    );
    if (apiKey?.trim()) keys[credentialProviderId ?? active] = apiKey.trim();
    assert(
      Object.keys(keys).length <= 50 &&
        Object.entries(keys).every(
          ([k, v]) => providers.some((p) => p.id === k) && v.length <= 8192,
        ),
      'Invalid provider credentials',
    );
    for (const p of providers) {
      const old = previous.modelProviders!.find((v) => v.id === p.id);
      assert(
        keys[p.id] || !old?.hasApiKey || old.keyStorage === p.keyStorage,
        'Re-enter your API key to change storage',
      );
    }
    for (const p of providers) {
      const old = previous.modelProviders!.find((v) => v.id === p.id);
      if (keys[p.id]) await this.credentials.save(p.baseUrl, p.keyStorage, keys[p.id], p.id);
      const known =
        !!keys[p.id] ||
        !!(
          old?.hasApiKey &&
          credentialBinding(old.baseUrl, old.id) === credentialBinding(p.baseUrl, p.id) &&
          old.keyStorage === p.keyStorage
        );
      p.hasApiKey = this.credentials.configured(p.baseUrl, p.keyStorage, known, p.id);
    }
    const configuration = model({ ...input.provider, id: input.provider.model }, selected);
    const { id: modelId, name: _, ...metadata } = configuration;
    const provider: ProviderSettings = {
      ...metadata,
      baseUrl: selected.baseUrl,
      api: selected.api,
      keyStorage: selected.keyStorage,
      model: modelId,
      providerId: selected.id,
      providerName: providerLabel(selected),
      serviceId: providerService(selected).id,
      serviceName: providerService(selected).name,
      groupName: providerGroupName(selected),
      enabled: selected.enabled,
      hasApiKey: selected.hasApiKey,
    };
    const s: Settings = {
      accessMode: previous.accessMode,
      provider,
      modelProviders: providers,
      petSize: input.petSize,
      language: input.language,
      activeSkin: defaults.activeSkin,
      reducedMotion: input.reducedMotion === true,
      capabilities: {
        office: input.capabilities?.office !== false,
        browser: input.capabilities?.browser !== false,
        computer: input.capabilities?.computer === true,
        canvas: input.capabilities?.canvas !== false,
        local: input.capabilities?.local !== false,
        subagents: input.capabilities?.subagents !== false,
      },
    };
    this.store.set('settings', JSON.stringify(s));
    for (const old of previous.modelProviders ?? []) {
      const next = providers.find((group) => group.id === old.id);
      if (
        old.hasApiKey &&
        (!next ||
          credentialBinding(next.baseUrl, next.id) !== credentialBinding(old.baseUrl, old.id) ||
          next.keyStorage !== old.keyStorage)
      )
        await this.credentials.removeProvider({
          baseUrl: old.baseUrl,
          keyStorage: old.keyStorage,
          providerId: old.id,
        });
    }
  }
  setMode(mode: string) {
    assert(['default', 'full'].includes(mode), 'Unsupported access mode');
    const s = this.get();
    s.accessMode = mode as Settings['accessMode'];
    this.store.set('settings', JSON.stringify(s));
  }
}
