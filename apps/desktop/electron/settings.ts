import type {
  Settings,
  ModelConfiguration,
  ModelProvider,
  ProviderSettings,
} from '../../../packages/contracts/src/index';
import { assert, id, modelUrl, text } from './util';
import { Store } from './store';
import { Credentials } from './credentials';

const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
function model(m: any): ModelConfiguration {
  const output = m.maxTokens ?? 8192,
    context = m.contextWindow ?? 131072,
    reasoning = m.reasoning ?? 'off';
  assert(
    Number.isInteger(output) &&
      output >= 256 &&
      output <= 65536 &&
      Number.isInteger(context) &&
      context >= 4096 &&
      context <= 2000000 &&
      output <= context,
    'Invalid model context or output token limit',
  );
  assert(levels.includes(reasoning), 'Invalid reasoning level');
  if (m.reasoningLevels != null)
    assert(
      Array.isArray(m.reasoningLevels) &&
        m.reasoningLevels.length > 0 &&
        m.reasoningLevels.length <= 7 &&
        m.reasoningLevels.every((l: string) => levels.includes(l)) &&
        m.reasoningLevels.includes(reasoning),
      'Select supported reasoning levels including the default level',
    );
  assert(
    m.temperature == null ||
      (typeof m.temperature === 'number' && m.temperature >= 0 && m.temperature <= 2),
    'Temperature must be between 0 and 2',
  );
  return {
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
    reasoning: 'off',
    vision: false,
    autoCompact: true,
    maxTokensField: 'max_tokens',
  },
  petSize: 160,
  reducedMotion: false,
  language: 'zh',
  activeSkin: 'dlow.white-bear',
  capabilities: { office: true, browser: true, canvas: true, computer: false, local: true, subagents: true },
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
    for (const p of s.modelProviders)
      p.hasApiKey = this.credentials.configured(p.baseUrl, p.keyStorage, p.hasApiKey, p.id);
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
        model(pid === active && m.id === c.model ? { ...c, id: c.model, name: m.name } : m),
      );
      if (pid === active && !models.some((m) => m.id === c.model))
        models.push(model({ ...c, id: c.model }));
      assert(new Set(models.map((m) => m.id)).size === models.length, 'Duplicate model ID');
      return {
        id: pid,
        name: text(p.name, 100, 'Provider name'),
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
        !!(old?.hasApiKey && old.baseUrl === p.baseUrl && old.keyStorage === p.keyStorage);
      p.hasApiKey = this.credentials.configured(p.baseUrl, p.keyStorage, known, p.id);
    }
    const configuration = model({ ...input.provider, id: input.provider.model });
    const { id: modelId, name: _, ...metadata } = configuration;
    const provider: ProviderSettings = {
      ...metadata,
      baseUrl: selected.baseUrl,
      api: selected.api,
      keyStorage: selected.keyStorage,
      model: modelId,
      providerId: selected.id,
      providerName: selected.name,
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
  }
  setMode(mode: string) {
    assert(['default', 'full'].includes(mode), 'Unsupported access mode');
    const s = this.get();
    s.accessMode = mode as Settings['accessMode'];
    this.store.set('settings', JSON.stringify(s));
  }
}
