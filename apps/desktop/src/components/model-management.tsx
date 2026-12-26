import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowUpRight,
  Box,
  Layers,
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  Globe,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ModelConfiguration, ModelProvider, ReasoningLevel } from '@dlow-pet/contracts';
import type { Host } from '../use-host';
import { command, native, webWorkbench } from '../host';
import {
  getModelProviders,
  modelConfiguration,
  PROVIDER_PRESETS,
  REASONING_LEVELS,
  selectProviderModel,
  providerServices,
  providerService,
  providerGroupName,
  providerLabel,
} from '../model-providers';
import { AnimatedSelect } from './animated-select';
import { Modal } from './floating-panel';
import { ReasoningControl } from './reasoning-control';
import { useSmartModel, resolveDraft } from './use-smart-model';
import { MODEL_PROVIDER_TEMPLATES, activeReasoningLevels, defaultReasoning, editModelParameters, resolveSmartModel, resolveModelRules } from '../../../../packages/contracts/src/model-rules';
import './model-management.css';

const defaultModel = (id = ''): ModelConfiguration => ({
  id,
  configurationMode: 'smart',
  overrides: {},
  contextWindow: 131072,
  maxTokens: 8192,
  reasoning: 'high',
  vision: false,
  autoCompact: true,
  maxTokensField: 'max_tokens',
});

export function ModelManagement({ host, onSaved }: { host: Host; onSaved: () => void }) {
  const { t } = useTranslation();
  const state = host.state!;
  const [providers, setProviders] = useState(() => getModelProviders(state.settings));
  const [active, setActive] = useState({
    providerId: state.settings.provider.providerId ?? 'legacy',
    modelId: state.settings.provider.model,
  });
  const [selected, setSelected] = useState(state.settings.provider.providerId ?? 'legacy');
  const [modelIndex, setModelIndex] = useState(0);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [showKey, setShowKey] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [gallery, setGallery] = useState(false);
  const [templateQuery, setTemplateQuery] = useState('');
  const [editor, setEditor] = useState<ModelConfiguration>();
  const [editorError, setEditorError] = useState('');
  const [modelSaving, setModelSaving] = useState(false);
  const modelSubmit = useRef(false);
  const editorSession = useRef(0);
  useLayoutEffect(() => {
    editorSession.current++;
    setEditorError('');
  }, [!!editor]);
  const currentEditor = useRef(editor);
  currentEditor.current = editor;
  const [editIndex, setEditIndex] = useState(-1);
  const [deleteId, setDeleteId] = useState('');
  const [deleteGroup, setDeleteGroup] = useState(false);
  const [query, setQuery] = useState('');
  const [discovered, setDiscovered] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  const [connection, setConnection] = useState('');
  const connectionRequest = useRef(0);
  const selectedProvider = useRef(selected);
  selectedProvider.current = selected;
  const lock = useRef(false);
  const busy = state.run?.status === 'running' || state.run?.status === 'starting';
  const connected = native || webWorkbench;
  const provider = providers.find((p) => p.id === selected) ?? providers[0];
  const model = provider.models[modelIndex];
  const savedProvider = getModelProviders(state.settings).find((p) => p.id === provider.id);
  const smart = useSmartModel(editor, setEditor, provider);
  const services = useMemo(() => providerServices(providers), [providers]);
  const service = services.find((item) => item.id === providerService(provider).id)!;
  const patchService = (changes: { name?: string; enabled?: boolean }) => {
    setProviders((current) =>
      current.map((item) => {
        if (providerService(item).id !== service.id) return item;
        return {
          ...item,
          ...(changes.enabled == null ? {} : { enabled: changes.enabled }),
          ...(changes.name == null
            ? {}
            : {
                service: { ...providerService(item), name: changes.name },
                name: item.service ? item.name : 'Default group',
              }),
        };
      }),
    );
    setDirty(true);
  };
  const addGroup = () => {
    const identity = providerService(provider);
    const created: ModelProvider = {
      ...provider,
      id: crypto.randomUUID(),
      name: t('Group {{number}}', { number: service.groups.length + 1 }),
      service: identity,
      accountGroup: undefined,
      enabled: true,
      hasApiKey: false,
      models: provider.models.map((model) => ({ ...model })),
    };
    setProviders((current) => [
      ...current.map((item) =>
        providerService(item).id === identity.id && !item.service
          ? { ...item, service: identity, name: 'Default group' }
          : item,
      ),
      created,
    ]);
    setSelected(created.id);
    setDirty(true);
  };
  const moveGroup = (serviceId: string) => {
    const target = services.find((item) => item.id === serviceId);
    if (!target || target.id === service.id) return;
    const identity = { id: target.id, name: target.name, source: target.source };
    setProviders((current) =>
      current.map((item) =>
        item.id === provider.id
          ? { ...item, service: identity }
          : providerService(item).id === target.id && !item.service
            ? { ...item, service: identity, name: 'Default group' }
            : item,
      ),
    );
    setDirty(true);
  };
  useEffect(() => {
    if (dirty || saving) return;
    const latest = getModelProviders(state.settings);
    setProviders(latest);
    setActive({
      providerId: state.settings.provider.providerId ?? 'legacy',
      modelId: state.settings.provider.model,
    });
    setSelected((id) => (latest.some((p) => p.id === id) ? id : latest[0].id));
  }, [state.settings, dirty, saving]);
  useEffect(
    () => () => {
      connectionRequest.current++;
    },
    [],
  );
  useLayoutEffect(() => {
    connectionRequest.current++;
    setChecking(false);
    setModelIndex(0);
    setDiscovered([]);
    setConnection('');
    setShowKey(false);
    setQuery('');
  }, [selected]);
  const patch = (changes: Partial<ModelProvider>) => {
    connectionRequest.current++;
    setChecking(false);
    setProviders((current) =>
      current.map((p) => (p.id === provider.id ? { ...p, ...changes } : p)),
    );
    setDirty(true);
    setConnection('');
    if (
      changes.baseUrl !== undefined ||
      changes.api !== undefined ||
      changes.keyStorage !== undefined
    )
      setDiscovered([]);
  };
  const patchModel = (changes: Partial<ModelConfiguration>) => {
    if (!model) return;
    if (
      changes.id !== undefined &&
      active.providerId === provider.id &&
      active.modelId === model.id
    )
      setActive({ providerId: provider.id, modelId: changes.id });
    patch({ models: provider.models.map((m, i) => (i === modelIndex ? editModelParameters(m, changes) : m)) });
  };
  const persist = async (next = providers, selection = active) => {
    if (lock.current || busy) return;
    lock.current = true;
    setSaving(true);
    try {
      const p = next.find((p) => p.id === selection.providerId);
      const m = p?.models.find((m) => m.id === selection.modelId);
      if (!p || !m) throw new Error(t('Choose a model before using this provider.'));
      await host.act('save_settings', {
        settings: { ...state.settings, modelProviders: next, provider: selectProviderModel(p, m) },
        apiKey: null,
        apiKeys: keys,
        credentialProviderId: provider.id,
      });
      setKeys({});
      setDirty(false);
      onSaved();
    } catch (error) {
      if (error instanceof Error) host.setError(error.message);
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };
  const addProvider = (preset: { id: string; name: string; baseUrl: string; api: ModelProvider['api']; models?: string[] }) => {
    const template = MODEL_PROVIDER_TEMPLATES.find(item => item.id === preset.id) ?? MODEL_PROVIDER_TEMPLATES.find(item => item.baseUrl === preset.baseUrl && item.api === preset.api);
    const created: ModelProvider = {
      id: crypto.randomUUID(),
      templateId: template?.id ?? preset.id,
      name: 'Default group',
      service: {
        id: crypto.randomUUID(),
        name: preset.name === 'Custom provider' ? t('New provider') : preset.name,
        source: 'manual',
      },
      baseUrl: preset.baseUrl,
      api: preset.api,
      enabled: true,
      keyStorage: 'system',
      hasApiKey: false,
      models: [],
    };
    created.models = (preset.models ?? template?.models ?? (preset.id === 'dlowapi' ? ['gpt-6.1-sol'] : []))
      .filter(id => resolveModelRules({ ...created, modelId: id }).enabled)
      .map(id => resolveSmartModel(created, defaultModel(id)));
    setProviders((current) => [...current, created]);
    setSelected(created.id);
    setDirty(true);
    setGallery(false);
  };
  const saveModel = async (event: FormEvent) => {
    event.preventDefault();
    if (!editor || modelSubmit.current) return;
    modelSubmit.current = true;
    const session = editorSession.current;
    setEditorError('');
    setModelSaving(true);
    try {
      let effective = editor;
      if (editor.configurationMode === 'smart') {
        try {
          const result = await resolveDraft(provider, editor);
          effective = { ...editor, ...result.model, ...editor.overrides, overrides: editor.overrides };
        } catch {
          if (editorSession.current === session)
            setEditorError('Could not resolve model defaults. Check the address or use fixed configuration.');
          return;
        }
      }
      if (
        editorSession.current !== session || !currentEditor.current ||
        currentEditor.current.id !== editor.id || selectedProvider.current !== provider.id
      ) return;
      const clean = {
        ...effective,
        id: editor.id.trim(),
        name: editor.name?.trim() || editor.id.trim(),
      };
      if (provider.models.some((m, i) => m.id === clean.id && i !== editIndex)) {
        setEditorError('Duplicate model ID');
        return;
      }
      if ((clean.maxTokens ?? 8192) > (clean.contextWindow ?? 131072)) {
        setEditorError('Invalid model context or output token limit');
        return;
      }
      const next = [...provider.models];
      if (editIndex < 0) next.push(clean);
      else next[editIndex] = clean;
      if (
        editIndex >= 0 &&
        active.providerId === provider.id &&
        active.modelId === provider.models[editIndex].id
      )
        setActive({ providerId: provider.id, modelId: clean.id });
      patch({ models: next });
      setModelIndex(editIndex < 0 ? next.length - 1 : editIndex);
      setEditor(undefined);
    } finally {
      modelSubmit.current = false;
      setModelSaving(false);
    }
  };
  const useModel = () => {
    if (!model || !provider.enabled) return;
    const selection = { providerId: provider.id, modelId: model.id };
    setActive(selection);
    void persist(providers, selection);
  };
  const removeProvider = () => {
    const target = providers.find((item) => item.id === deleteId);
    if (!target) return;
    const removing = new Set(
      deleteGroup
        ? [deleteId]
        : providers
            .filter((item) => providerService(item).id === providerService(target).id)
            .map((item) => item.id),
    );
    const fallback = providers.find(
      (item) => !removing.has(item.id) && item.enabled && item.models.length,
    );
    if (removing.has(active.providerId) && !fallback) {
      host.setError(t('Keep one provider with a model. You can disable it instead.'));
      setDeleteId('');
      return;
    }
    if (removing.has(active.providerId) && fallback)
      setActive({ providerId: fallback.id, modelId: fallback.models[0].id });
    const next = providers.filter((item) => !removing.has(item.id));
    setProviders(next);
    if (removing.has(selected)) setSelected(next[0].id);
    setKeys((current) =>
      Object.fromEntries(Object.entries(current).filter(([id]) => !removing.has(id))),
    );
    setDeleteId('');
    setDirty(true);
  };
  const check = async () => {
    const request = ++connectionRequest.current;
    host.setError('');
    setChecking(true);
    setConnection('');
    const id = provider.id;
    const isCurrent = () =>
      request === connectionRequest.current && id === selectedProvider.current;
    try {
      const result = await command<{ models: string[] }>('test_connection', { providerId: id, provider: { baseUrl: provider.baseUrl, api: provider.api, keyStorage: provider.keyStorage }, apiKey: keys[id] || undefined });
      if (isCurrent()) {
        setDiscovered(result?.models ?? []);
        setConnection(t('Connection successful'));
      }
    } catch {
      if (isCurrent()) setConnection(t('Connection failed. Check the address and key.'));
    } finally {
      if (isCurrent()) setChecking(false);
    }
  };
  return (
    <div className="preferences-content model-management">
      <div className="page-heading model-management-heading">
        <div>
          <h1>{t('Model service')}</h1>
          <p>{t('Your providers and models, ready in every conversation.')}</p>
        </div>
        <button
          type="button"
          className="button"
          onClick={() => setGallery(true)}
          disabled={saving || providers.length >= 50}
        >
          <Plus size={16} />
          {t('Add provider')}
        </button>
      </div>
      <form
        aria-busy={saving}
        onSubmit={(event) => {
          event.preventDefault();
          void persist();
        }}
      >
        <fieldset
          className="provider-workspace"
          disabled={saving}
          style={{ padding: 0, margin: 0, minWidth: 0 }}
        >
          <aside className="provider-sidebar" aria-label={t('Providers')}>
            <span className="provider-list-title">{t('Your providers')}</span>
            {services.map((item) => (
              <button
                type="button"
                key={item.id}
                className={`provider-item ${item.id === service.id ? 'selected' : ''}`}
                onClick={() =>
                  setSelected(
                    item.groups.find((group) => group.id === active.providerId)?.id ??
                      item.groups[0].id,
                  )
                }
                aria-current={item.id === service.id ? 'true' : undefined}
              >
                {item.groups.some((group) => group.baseUrl.includes('dlowapi.me')) ||
                item.source === 'account' ? (
                  <img src="/brand.png" alt="" />
                ) : (
                  <Box size={17} />
                )}
                <span>
                  {t(item.name)}
                  <small>
                    {t(item.groups.length === 1 ? '1 group' : '{{count}} groups', {
                      count: item.groups.length,
                    })}
                  </small>
                </span>
                <i
                  className={`provider-dot ${item.groups.some((group) => group.enabled && group.hasApiKey) ? 'ready' : ''}`}
                />
              </button>
            ))}
            <button className="provider-add" type="button" onClick={() => setGallery(true)}>
              <Plus size={15} />
              {t('Add provider')}
            </button>
            <div className="provider-sidebar-note">
              <ShieldCheck size={15} />
              <span>{t('Keys stay on this device.')}</span>
            </div>
          </aside>
          <section
            className="provider-detail model-settings"
            key={service.id}
            aria-label={t('Provider settings')}
          >
            <div className="provider-detail-heading">
              <div
                className={`provider-emblem ${provider.baseUrl.includes('dlowapi.me') ? 'dlow' : ''}`}
              >
                {provider.baseUrl.includes('dlowapi.me') ? (
                  <img src="/brand.png" alt="" />
                ) : (
                  <Box size={22} />
                )}
              </div>
              <div>
                <h2>{t(service.name)}</h2>
                <small>
                  {t('{{groups}} groups · {{models}} models', {
                    groups: service.groups.length,
                    models: service.modelCount,
                  })}
                </small>
              </div>
              <label className="provider-enabled">
                <span>{t(service.groups.some((group) => group.enabled) ? 'Enabled' : 'Disabled')}</span>
                <input
                  type="checkbox"
                  className="setting-switch"
                  aria-label={t('Provider enabled')}
                  checked={service.groups.some((group) => group.enabled)}
                  onChange={(e) => patchService({ enabled: e.target.checked })}
                />
              </label>
              <button
                type="button"
                className="icon-button"
                aria-label={t('Remove provider')}
                onClick={() => {
                  setDeleteGroup(false);
                  setDeleteId(provider.id);
                }}
                disabled={saving}
              >
                <Trash2 size={16} />
              </button>
            </div>
            <div className="provider-group-selector">
              <div role="tablist" aria-label={t('Connection groups')}>
                {service.groups.map((group) => (
                  <button
                    type="button"
                    role="tab"
                    key={group.id}
                    aria-selected={group.id === provider.id}
                    tabIndex={group.id === provider.id ? 0 : -1}
                    className={`provider-group-tab ${group.id === provider.id ? 'selected' : ''}`}
                    onClick={() => setSelected(group.id)}
                    onKeyDown={(event) => {
                      let index = service.groups.findIndex((item) => item.id === group.id);
                      if (event.key === 'ArrowRight') index = (index + 1) % service.groups.length;
                      else if (event.key === 'ArrowLeft')
                        index = (index - 1 + service.groups.length) % service.groups.length;
                      else if (event.key === 'Home') index = 0;
                      else if (event.key === 'End') index = service.groups.length - 1;
                      else return;
                      event.preventDefault();
                      setSelected(service.groups[index].id);
                      event.currentTarget.parentElement
                        ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                        [index]?.focus();
                    }}
                  >
                    <Layers size={14} />
                    <span>{t(providerGroupName(group))}</span>
                    <small>{group.models.length}</small>
                    <i
                      className={`provider-dot ${group.enabled && group.hasApiKey ? 'ready' : ''}`}
                    />
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="provider-group-add"
                disabled={saving || providers.length >= 50}
                onClick={addGroup}
                aria-label={t('Add group')}
              >
                <Plus size={14} />
                {t('Add group')}
              </button>
            </div>
            <div className="provider-group-heading">
              <div>
                <strong>{t(providerGroupName(provider))}</strong>
                <small>
                  {t(
                    provider.accountGroup
                      ? 'Synced from your account'
                      : 'Separate key and model settings',
                  )}
                </small>
              </div>
              <label className="provider-enabled">
                <span>{t('Group enabled')}</span>
                <input
                  type="checkbox"
                  className="setting-switch"
                  aria-label={t('Group enabled')}
                  checked={provider.enabled}
                  onChange={(event) => patch({ enabled: event.target.checked })}
                />
              </label>
              <button
                type="button"
                className="icon-button"
                aria-label={t('Remove group')}
                disabled={service.groups.length < 2 || saving}
                onClick={() => {
                  setDeleteGroup(true);
                  setDeleteId(provider.id);
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
            <div className="provider-connection-fields">
              <label className="model-field">
                <span>{t('Provider name')}</span>
                <input
                  aria-label={t('Provider name')}
                  required
                  maxLength={100}
                  value={service.name}
                  onChange={(e) => patchService({ name: e.target.value })}
                />
              </label>
              <label className="model-field">
                <span>{t('Group name')}</span>
                <input
                  aria-label={t('Group name')}
                  required
                  maxLength={100}
                  value={provider.service ? provider.name : t('Default group')}
                  disabled={!!provider.accountGroup}
                  onChange={(event) =>
                    patch({ service: providerService(provider), name: event.target.value })
                  }
                />
              </label>
              {services.length > 1 && (
                <div className="model-field">
                  <span>{t('Belongs to provider')}</span>
                  <AnimatedSelect
                    label={t('Belongs to provider')}
                    value={service.id}
                    disabled={saving || !!provider.accountGroup}
                    onChange={moveGroup}
                    options={services.map((item) => ({ value: item.id, label: t(item.name) }))}
                  />
                </div>
              )}
              <label className="model-field">
                <span>Base URL</span>
                <input
                  type="url"
                  required
                  aria-label="Base URL"
                  spellCheck={false}
                  placeholder="https://api.example.com/v1"
                  value={provider.baseUrl}
                  onChange={(e) => patch({ baseUrl: e.target.value })}
                />
              </label>
              <div className="model-field">
                <span>{t('API protocol')}</span>
                <AnimatedSelect
                  label={t('API protocol')}
                  value={provider.api}
                  disabled={saving}
                  onChange={(api) => patch({ api: api as ModelProvider['api'] })}
                  options={[
                    {
                      value: 'openai-completions',
                      label: 'OpenAI Chat Completions',
                      detail: '/v1/chat/completions',
                    },
                    {
                      value: 'openai-responses',
                      label: 'OpenAI Responses',
                      detail: '/v1/responses',
                    },
                    {
                      value: 'anthropic-messages',
                      label: 'Anthropic Messages',
                      detail: '/v1/messages',
                    },
                  ]}
                />
              </div>
              <label className="model-field">
                <span>{t('API key')}</span>
                <div className="provider-key">
                  <input
                    type={showKey ? 'text' : 'password'}
                    aria-label={t('API key')}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!connected}
                    placeholder={t(
                      provider.hasApiKey
                        ? 'Key saved · leave blank to keep it'
                        : 'Enter your API key',
                    )}
                    value={keys[provider.id] ?? ''}
                    onChange={(e) => {
                      const value = e.currentTarget.value;
                      connectionRequest.current++;
                      setChecking(false);
                      setDiscovered([]);
                      setConnection('');
                      setKeys((current) => ({ ...current, [provider.id]: value }));
                      setDirty(true);
                    }}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t(showKey ? 'Hide key' : 'Show key')}
                    onClick={() => setShowKey(!showKey)}
                  >
                    {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </label>
              <details className="provider-storage">
                <summary>
                  {t('API key storage')}
                  <span>
                    {t(
                      provider.keyStorage === 'local'
                        ? 'Local configuration file'
                        : 'System credential store',
                    )}
                  </span>
                </summary>
                <AnimatedSelect
                  label={t('API key storage')}
                  value={provider.keyStorage}
                  disabled={saving}
                  onChange={(keyStorage) => patch({ keyStorage: keyStorage as 'system' | 'local' })}
                  options={[
                    { value: 'system', label: t('System credential store') },
                    { value: 'local', label: t('Local configuration file (no keychain prompts)') },
                  ]}
                />
                <p>
                  {t(
                    provider.keyStorage === 'local'
                      ? 'Saved as plain text in your app data folder, protected by local file permissions. Other software running as you can read it.'
                      : 'Uses your operating system credential store. Development builds may require authorization again after an update.',
                  )}
                </p>
                {provider.keyStorage !== savedProvider?.keyStorage &&
                  provider.hasApiKey && (
                    <p className="field-notice">
                      {t(
                        'Re-enter your API key to change storage. Existing keys are not copied automatically.',
                      )}
                    </p>
                  )}
              </details>
            </div>
            <div className="provider-models-heading">
              <h3>
                {t('Models')}
                <span>{provider.models.length}</span>
              </h3>
              <div>
                <button
                  type="button"
                  className="text-button"
                  disabled={
                    !connected || checking || !provider.baseUrl.trim() ||
                    !(keys[provider.id]?.trim() ||
                      (provider.hasApiKey && provider.keyStorage === savedProvider?.keyStorage))
                  }
                  title={t(
                    'Fetch models from this provider',
                  )}
                  onClick={() => void check()}
                >
                  {checking ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}{' '}
                  {t('Fetch models')}
                </button>
                <button
                  type="button"
                  className="button small"
                  onClick={() => {
                    setEditIndex(-1);
                    setEditor(defaultModel());
                  }}
                >
                  <Plus size={14} />
                  {t('Add model')}
                </button>
              </div>
            </div>
            {provider.accountGroup && provider.models.some(m => !m.vision) && (
              <button type="button" className="text-button" disabled={saving}
                onClick={() => patch({ models: provider.models.map(m => m.vision ? m : editModelParameters(m, { vision: true })) })}>
                {t('Enable image input for all models in this group')}
              </button>
            )}
            {connection && (
              <p className="provider-connection-status" role="status">
                {connection}
              </p>
            )}
            {discovered.length > 0 && (
              <div className="discovered-models">
                <label>
                  <Search size={14} />
                  <input
                    type="search"
                    aria-label={t('Search available models')}
                    placeholder={t('Search available models')}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
                <div>
                  {discovered
                    .filter((id) => id.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
                    .slice(0, 100)
                    .map((id) => (
                      <button
                        type="button"
                        key={id}
                        disabled={provider.models.some((m) => m.id === id)}
                        onClick={() => {
                          setEditIndex(-1);
                          setEditor(defaultModel(id));
                        }}
                      >
                        <span>{id}</span>
                        {provider.models.some((m) => m.id === id) ? (
                          <Check size={14} />
                        ) : (
                          <Plus size={14} />
                        )}
                      </button>
                    ))}
                </div>
              </div>
            )}
            {!provider.models.length ? (
              <div className="provider-empty">
                <Sparkles size={24} />
                <strong>{t('A place for your models')}</strong>
                <p>{t('Add a model ID, or save your key and fetch the available models.')}</p>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    setEditIndex(-1);
                    setEditor(defaultModel());
                  }}
                >
                  <Plus size={15} />
                  {t('Add model')}
                </button>
              </div>
            ) : (
              <>
                <div className="provider-model-list">
                  {provider.models.map((m, i) => (
                    <button
                      type="button"
                      key={i}
                      className={`provider-model-row ${modelIndex === i ? 'selected' : ''}`}
                      onClick={() => setModelIndex(i)}
                    >
                      <span className="model-row-icon">
                        <Sparkles size={16} />
                      </span>
                      <span>
                        <strong>{m.name || m.id}</strong>
                        <small>
                          {m.id}
                          {m.vision ? ` · ${t('Images')}` : ''}
                        </small>
                      </span>
                      {active.providerId === provider.id && active.modelId === m.id ? (
                        <span className="model-active-badge">
                          <Check size={11} />
                          {t('In use')}
                        </span>
                      ) : (
                        <ChevronRight size={14} />
                      )}
                    </button>
                  ))}
                </div>
                {model && (
                  <div className="model-inline-editor">
                    <div className="model-editor-heading">
                      <h3>{t('Model configuration')}</h3>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={t('Edit model')}
                        onClick={() => {
                          setEditIndex(modelIndex);
                          setEditor({ ...model });
                        }}
                      >
                        <Pencil size={14} />
                      </button>
                    </div>
                    <label className="model-field field setting-row">
                      <span className="field-label">{t('Model ID')}</span>
                      <input
                        aria-label={t('Model ID')}
                        required
                        maxLength={200}
                        value={model.id}
                        onChange={(e) => patchModel({ id: e.target.value })}
                      />
                    </label>
                    <div className="advanced-model-fields">
                      <h3 className="settings-subheading">{t('Model behavior')}</h3>
                      <div className="model-field">
                        <span>{t('Reasoning effort')}</span>
                        <ReasoningControl
                          inline
                          disabled={saving}
                          value={model.reasoning ?? 'high'}
                          levels={
                            model.reasoningLevels?.length ? model.reasoningLevels : REASONING_LEVELS
                          }
                          onChange={(reasoning) => patchModel({ reasoning })}
                        />
                      </div>
                      <div className="model-limits">
                        <label className="model-field">
                          <span>{t('Context window (tokens)')}</span>
                          <input
                            type="number"
                            aria-label={t('Context window (tokens)')}
                            min={4096}
                            max={10000000}
                            value={model.contextWindow ?? 131072}
                            onChange={(e) => patchModel({ contextWindow: Number(e.target.value) })}
                          />
                        </label>
                        <label className="model-field">
                          <span>{t('Maximum output tokens')}</span>
                          <input
                            type="number"
                            aria-label={t('Maximum output tokens')}
                            min={256}
                            max={2000000}
                            value={model.maxTokens ?? 8192}
                            onChange={(e) => patchModel({ maxTokens: Number(e.target.value) })}
                          />
                        </label>
                      </div>
                      <label className="model-toggle">
                        <span>{t('Model accepts images')}</span>
                        <input
                          type="checkbox"
                          aria-label={t('Model accepts images')}
                          className="setting-switch"
                          checked={model.vision ?? false}
                          onChange={(e) => patchModel({ vision: e.target.checked })}
                        />
                      </label>
                      <label className="model-toggle">
                        <span>{t('Automatically compact long context')}</span>
                        <input
                          type="checkbox"
                          aria-label={t('Automatically compact long context')}
                          className="setting-switch"
                          checked={model.autoCompact ?? true}
                          onChange={(e) => patchModel({ autoCompact: e.target.checked })}
                        />
                      </label>
                    </div>
                    <div className="model-use-row">
                      <small>{t('Changes apply to the next request.')}</small>
                      <button
                        className="button small"
                        type="button"
                        disabled={
                          busy || saving || !provider.enabled || !connected || !model.id.trim()
                        }
                        onClick={useModel}
                      >
                        {t(
                          active.providerId === provider.id && active.modelId === model.id
                            ? 'Save and use'
                            : 'Use this model',
                        )}
                        <ArrowUpRight size={14} />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </fieldset>
        <div className="provider-save-bar">
          <span>
            {t(
              busy
                ? 'Wait for the current task before saving settings.'
                : dirty
                  ? 'Unsaved changes'
                  : 'All changes saved',
            )}
          </span>
          <button
            className="button primary"
            type="submit"
            disabled={saving || busy || !dirty || !connected}
          >
            {saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}{' '}
            {t(saving ? 'Saving…' : 'Save settings')}
          </button>
        </div>
      </form>
      <Modal open={gallery} onClose={() => setGallery(false)} label={t('Add provider')}>
        <div className="dialog-heading">
          <div>
            <h2>{t('Add provider')}</h2>
            <p>{t('Choose a service. Your API key is all you need to connect.')}</p>
          </div>
          <button className="icon-button" onClick={() => setGallery(false)} aria-label={t('Close')}>
            <X size={18} />
          </button>
        </div>
        <label className="provider-template-search">
          <Search size={16} />
          <input type="search" aria-label={t('Search providers')} placeholder={t('Search providers')} value={templateQuery} onChange={event => setTemplateQuery(event.target.value)} />
        </label>
        <div className="provider-gallery">
          {gallery && [...PROVIDER_PRESETS, ...MODEL_PROVIDER_TEMPLATES.filter(item => !PROVIDER_PRESETS.some(p => p.baseUrl === item.baseUrl && p.api === item.api))].filter(preset => `${preset.name} ${preset.baseUrl}`.toLowerCase().includes(templateQuery.toLowerCase())).map((preset) => (
            <button
              key={`${preset.id}:${preset.api}:${preset.baseUrl}`}
              type="button"
              className={`provider-preset ${'featured' in preset ? 'featured' : ''}`}
              onClick={() => addProvider(preset)}
            >
              <span className="preset-icon">
                {preset.id === 'dlowapi' ? (
                  <img src="/brand.png" alt="" />
                ) : preset.id === 'custom' ? (
                  <Plus size={22} />
                ) : (
                  <Globe size={22} />
                )}
              </span>
              <span>
                <strong>{t(preset.name)}</strong>
                <small>{t(preset.detail)}</small>
              </span>
              <ChevronRight size={16} />
            </button>
          ))}
        </div>
        <p className="provider-gallery-note">
          <ShieldCheck size={14} />
          {t('No account required. Credentials are saved by your desktop app.')}
        </p>
      </Modal>
      <Modal
        open={!!editor}
        onClose={() => setEditor(undefined)}
        label={t(editIndex < 0 ? 'Add model' : 'Edit model')}
      >
        {editor && (
          <form
            className="model-dialog-form"
            onSubmit={saveModel}
            onChange={() => { if (editorError) setEditorError(''); }}
            aria-busy={modelSaving}
          >
            <div className="dialog-heading">
              <div>
                <h2>{t(editIndex < 0 ? 'Add model' : 'Edit model')}</h2>
                <p>{providerLabel(provider)}</p>
              </div>
              <button
                className="icon-button"
                type="button"
                onClick={() => setEditor(undefined)}
                aria-label={t('Close')}
              >
                <X size={18} />
              </button>
            </div>
            <div className="model-dialog-fields" inert={modelSaving}>
              <div className="smart-model-card">
                <label className="model-toggle">
                  <span><Sparkles size={16} />{t('Smart configuration')}</span>
                  <input type="checkbox" className="setting-switch" aria-label={t('Smart configuration')}
                    checked={editor.configurationMode === 'smart'}
                    onChange={event => smart.toggle(event.target.checked)} />
                </label>
                <p>{t(editor.configurationMode === 'smart' ? 'Model defaults adapt to your provider. Your edits take priority.' : 'Fixed configuration keeps the values you save.')}</p>
                <div className="smart-model-feedback" role="status" data-status={smart.status}>
                  {smart.status === 'resolving' ? <LoaderCircle size={13} className="spin" /> : <ShieldCheck size={13} />}
                  <span>{t(smart.status === 'matched' ? 'Smart defaults matched' : smart.status === 'fallback' ? 'Using general defaults. Check your provider’s model limits.' : smart.status === 'error' ? 'Could not resolve model defaults. Check the address or use fixed configuration.' : smart.status === 'resolving' ? 'Matching model defaults…' : editor.configurationMode === 'smart' ? 'Enter a model ID to match its defaults.' : 'Fixed configuration')}</span>
                  <button type="button" className="text-button" onClick={smart.restore} disabled={!editor.id.trim()}>{t('Restore defaults')}</button>
                </div>
              </div>
              <label className="model-field">
                <span>{t('Model ID')}</span>
                <input
                  autoFocus
                  required
                  aria-label={t('Model ID')}
                  maxLength={200}
                  value={editor.id}
                  onChange={(e) => setEditor({ ...editor, id: e.target.value })}
                />
              </label>
              <label className="model-field">
                <span>{t('Display name (optional)')}</span>
                <input
                  aria-label={t('Display name (optional)')}
                  value={editor.name ?? ''}
                  onChange={(e) => setEditor({ ...editor, name: e.target.value })}
                />
              </label>
              <div className="model-limits">
                <label className="model-field">
                  <span>{t('Context window (tokens)')}</span>
                  <input
                    type="number"
                    required
                    aria-label={t('Context window (tokens)')}
                    min={4096}
                    max={10000000}
                    value={editor.contextWindow ?? 131072}
                    onChange={(e) =>
                      smart.edit({ contextWindow: Number(e.target.value) })
                    }
                  />
                </label>
                <label className="model-field">
                  <span>{t('Maximum output tokens')}</span>
                  <input
                    type="number"
                    required
                    aria-label={t('Maximum output tokens')}
                    min={256}
                    max={2000000}
                    value={editor.maxTokens ?? 8192}
                    onChange={(e) => smart.edit({ maxTokens: Number(e.target.value) })}
                  />
                </label>
              </div>
              <label className="model-toggle">
                <span>{t('Model accepts images')}</span>
                <input
                  type="checkbox"
                  className="setting-switch"
                  checked={editor.vision ?? false}
                  onChange={(e) => smart.edit({ vision: e.target.checked })}
                />
              </label>
              <details className="model-advanced" open>
                <summary>{t('Advanced configuration')}</summary>
                <div className="model-field">
                  <span>{t('Supported reasoning levels')}</span>
                  <p className="model-field-hint">
                    {t('Select the levels your model accepts. Their order sets the slider range.')}
                  </p>
                  <div className="reasoning-level-options">
                    {activeReasoningLevels([...new Set([...(editor.reasoningLevels ?? []), ...REASONING_LEVELS])]).map((level) => (
                      <label key={level}>
                        <input
                          type="checkbox"
                          checked={(editor.reasoningLevels ?? REASONING_LEVELS).includes(level)}
                          onChange={(e) => {
                            const levels = activeReasoningLevels([...new Set([...(editor.reasoningLevels ?? []), ...REASONING_LEVELS])]).filter((l) =>
                              l === level
                                ? e.target.checked
                                : (editor.reasoningLevels ?? REASONING_LEVELS).includes(l),
                            );
                            if (!levels.length) return;
                            smart.edit({
                              reasoningLevels: levels,
                              reasoning: levels.includes(editor.reasoning ?? 'high')
                                ? editor.reasoning
                                : defaultReasoning(levels),
                            });
                          }}
                        />
                        {t(level)}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="model-field">
                  <span>{t('Default reasoning')}</span>
                  <ReasoningControl
                    inline
                    value={editor.reasoning ?? 'high'}
                    levels={editor.reasoningLevels ?? REASONING_LEVELS}
                    onChange={(reasoning) => smart.edit({ reasoning })}
                  />
                </div>
                <label className="model-field">
                  <span>{t('Temperature (optional)')}</span>
                  <input
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    placeholder={t('Model default')}
                    value={editor.temperature ?? ''}
                    onChange={(e) =>
                      smart.edit({
                        temperature: e.target.value === '' ? null : Number(e.target.value),
                      })
                    }
                  />
                </label>
                <div className="model-field">
                  <span>{t('Output token parameter')}</span>
                  <AnimatedSelect
                    label={t('Output token parameter')}
                    value={editor.maxTokensField ?? 'max_tokens'}
                    options={[
                      { value: 'max_tokens', label: 'max_tokens' },
                      { value: 'max_completion_tokens', label: 'max_completion_tokens' },
                    ]}
                    onChange={(field) =>
                      smart.edit({
                        maxTokensField: field as ModelConfiguration['maxTokensField'],
                      })
                    }
                  />
                </div>
                <label className="model-toggle">
                  <span>{t('Automatically compact long context')}</span>
                  <input
                    type="checkbox"
                    className="setting-switch"
                    checked={editor.autoCompact ?? true}
                    onChange={(e) => smart.edit({ autoCompact: e.target.checked })}
                  />
                </label>
              </details>
            </div>
            {editorError && <p className="model-dialog-error" role="alert">{t(editorError)}</p>}
            <div className="dialog-actions">
              {editIndex >= 0 && (
                <button
                  className="text-button danger"
                  type="button"
                  onClick={() => {
                    const remaining = provider.models.filter((_, i) => i !== editIndex);
                    if (
                      active.providerId === provider.id &&
                      active.modelId === provider.models[editIndex].id
                    ) {
                      if (!remaining.length) {
                        setEditorError('Keep one provider with a model. You can disable it instead.');
                        return;
                      }
                      setActive({ providerId: provider.id, modelId: remaining[0].id });
                    }
                    patch({ models: remaining });
                    setModelIndex(0);
                    setEditor(undefined);
                  }}
                >
                  <Trash2 size={14} />
                  {t('Remove model')}
                </button>
              )}
              <span />
              <button className="button" type="button" onClick={() => setEditor(undefined)}>
                {t('Cancel')}
              </button>
              <button className="button primary" type="submit" disabled={modelSaving}>
                {t('Save model')}
              </button>
            </div>
          </form>
        )}
      </Modal>
      <Modal
        open={!!deleteId}
        onClose={() => setDeleteId('')}
        label={t(deleteGroup ? 'Remove group' : 'Remove provider')}
      >
        <div className="dialog-heading">
          <div>
            <h2>{t(deleteGroup ? 'Remove group' : 'Remove provider')}</h2>
            <p>
              {t(
                deleteGroup
                  ? 'Remove this group and its local model settings? Other groups stay available.'
                  : 'Remove this provider and all its groups? Your conversations stay on this device.',
              )}
            </p>
          </div>
        </div>
        <div className="dialog-actions">
          <button className="button" onClick={() => setDeleteId('')}>
            {t('Cancel')}
          </button>
          <button className="button danger" onClick={removeProvider}>
            {t(deleteGroup ? 'Remove group' : 'Remove provider')}
          </button>
        </div>
      </Modal>
    </div>
  );
}
