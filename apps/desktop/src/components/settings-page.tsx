import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, LoaderCircle, Power, ShieldCheck } from 'lucide-react';
import type { ComputerUseStatus, ProviderSettings, Settings } from '@dlow-pet/contracts';
import { native, webWorkbench } from '../host';
import { UpdatePanel } from './update-panel';
import type { Host } from '../use-host';

export type SettingsCategory = 'general' | 'appearance' | 'model' | 'tools' | 'account' | 'skills';

const headings = {
  general: ['General', 'Set your language and desktop preferences.'],
  model: ['Model service', 'Configure your connection and how the model responds.'],
  tools: ['Built-in tools', 'Choose the tools available to your conversations.'],
  all: ['Settings', 'Manage your model connection, language and tools.'],
} as const;

function SettingRow({
  label,
  detail,
  children,
}: {
  label: string;
  detail?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <label className="field setting-row">
      <span className="field-label">
        {t(label)}
        {detail && <small>{detail}</small>}
      </span>
      {children}
    </label>
  );
}

// Keep edits in other categories while accepting changes made by another host surface.
function reconcile<T extends object>(draft: T, previous: T, latest: T): T {
  const result = { ...latest };
  for (const key of Object.keys(draft) as (keyof T)[]) {
    if (!Object.is(draft[key], previous[key])) result[key] = draft[key];
  }
  return result;
}

export function SettingsPage({
  host,
  onSaved,
  category = 'all',
}: {
  host: Host;
  onSaved: () => void;
  category?: SettingsCategory | 'all';
}) {
  const { t } = useTranslation();
  const state = host.state!;
  const [settings, setSettings] = useState<Settings>(state.settings);
  const previous = useRef(state.settings);
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connection, setConnection] = useState('');
  const [computerStatus, setComputerStatus] = useState<ComputerUseStatus>();
  const [checkingComputer, setCheckingComputer] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [receipt, setReceipt] = useState<{
    submitted: Settings;
    model: boolean;
    general: boolean;
    tools: boolean;
  }>();
  useEffect(() => {
    const baseline = previous.current;
    const latest = state.settings;
    setSettings((draft) => ({
      ...latest,
      provider: reconcile(
        draft.provider,
        receipt?.model ? receipt.submitted.provider : baseline.provider,
        latest.provider,
      ),
      capabilities: reconcile(
        draft.capabilities,
        receipt?.tools ? receipt.submitted.capabilities : baseline.capabilities,
        latest.capabilities,
      ),
      language:
        draft.language === (receipt?.general ? receipt.submitted.language : baseline.language)
          ? latest.language
          : draft.language,
    }));
    previous.current = latest;
    if (receipt) setReceipt(undefined);
  }, [state.settings, receipt]);
  const connected = native || webWorkbench;
  const busy = state.run?.status === 'running' || state.run?.status === 'starting';
  const providerDirty =
    !!key ||
    Object.keys(settings.provider).some(
      (name) =>
        !Object.is(
          settings.provider[name as keyof ProviderSettings],
          state.settings.provider[name as keyof ProviderSettings],
        ),
    );
  const generalDirty = settings.language !== state.settings.language;
  const toolsDirty = Object.keys(settings.capabilities).some(
    (name) =>
      settings.capabilities[name as keyof Settings['capabilities']] !==
      state.settings.capabilities[name as keyof Settings['capabilities']],
  );
  const dirty =
    category === 'model'
      ? providerDirty
      : category === 'general'
        ? generalDirty
        : category === 'tools'
          ? toolsDirty
          : providerDirty || generalDirty || toolsDirty;
  const patchProvider = (patch: Partial<ProviderSettings>) => {
    setSettings((current) => ({ ...current, provider: { ...current.provider, ...patch } }));
    setConnection('');
    if (patch.baseUrl !== undefined) setModels([]);
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const includesModel = category === 'model' || category === 'all';
    const next = {
      ...state.settings,
      ...(includesModel
        ? { provider: { ...settings.provider, hasApiKey: state.settings.provider.hasApiKey } }
        : {}),
      ...(category === 'general' || category === 'all' ? { language: settings.language } : {}),
      ...(category === 'tools' || category === 'all'
        ? { capabilities: settings.capabilities }
        : {}),
    };
    setSaving(true);
    setConnection('');
    try {
      await host.act('save_settings', {
        settings: next,
        apiKey: includesModel ? key || null : null,
      });
      if (includesModel) setKey((current) => (current === key ? '' : current));
      setReceipt({
        submitted: next,
        model: includesModel,
        general: category === 'general' || category === 'all',
        tools: category === 'tools' || category === 'all',
      });
      onSaved();
    } catch {
      // The host reports the error; keep unsaved fields and the in-memory key available for retry.
    } finally {
      setSaving(false);
    }
  };
  if (category === 'appearance' || category === 'account' || category === 'skills') return null;
  const [title, subtitle] = headings[category];
  return (
    <div className="preferences-content">
      <div className="page-heading">
        <div>
          <h1>{t(title)}</h1>
          <p>{t(subtitle)}</p>
        </div>
      </div>
      <form onSubmit={(event) => void save(event)} className="settings-form">
        {(category === 'model' || category === 'all') && (
          <section className="settings-card model-settings" aria-label={t('Model service')}>
            <h2 className="settings-subheading">{t('Connection')}</h2>
            <div className="settings-fields">
              <SettingRow
                label="Base URL"
                detail={t('OpenAI-compatible endpoint, including New API.')}
              >
                <input
                  type="url"
                  required
                  aria-label={t('Base URL')}
                  value={settings.provider.baseUrl}
                  onChange={(event) => patchProvider({ baseUrl: event.target.value })}
                />
              </SettingRow>
              <SettingRow label="Model ID">
                <input
                  required
                  aria-label={t('Model ID')}
                  value={settings.provider.model}
                  onChange={(event) => patchProvider({ model: event.target.value })}
                />
              </SettingRow>
              <SettingRow
                label="API key storage"
                detail={
                  <>
                    {t(
                      (settings.provider.keyStorage ?? 'system') === 'local'
                        ? 'Saved as plain text in your app data folder, protected by local file permissions. Other software running as you can read it.'
                        : 'Uses your operating system credential store. Development builds may require authorization again after an update.',
                    )}
                    {(settings.provider.keyStorage ?? 'system') !==
                      (state.settings.provider.keyStorage ?? 'system') && (
                      <span className="field-notice">
                        {t(
                          'Re-enter your API key to change storage. Existing keys are not copied automatically.',
                        )}
                      </span>
                    )}
                  </>
                }
              >
                <select
                  aria-label={t('API key storage')}
                  value={settings.provider.keyStorage ?? 'system'}
                  disabled={!connected}
                  onChange={(event) =>
                    patchProvider({ keyStorage: event.target.value as 'system' | 'local' })
                  }
                >
                  <option value="system">{t('System credential store')}</option>
                  <option value="local">
                    {t('Local configuration file (no keychain prompts)')}
                  </option>
                </select>
              </SettingRow>
              <SettingRow
                label="API key"
                detail={t(
                  'Your key is never sent to the chat interface or stored in browser storage.',
                )}
              >
                <input
                  type="password"
                  aria-label={t('API key')}
                  required={
                    (settings.provider.keyStorage ?? 'system') !==
                    (state.settings.provider.keyStorage ?? 'system')
                  }
                  autoComplete="off"
                  spellCheck={false}
                  disabled={!connected}
                  value={key}
                  onChange={(event) => {
                    setKey(event.target.value);
                    setConnection('');
                  }}
                  placeholder={t(
                    state.settings.provider.hasApiKey &&
                      (settings.provider.keyStorage ?? 'system') ===
                        (state.settings.provider.keyStorage ?? 'system')
                      ? 'Key saved · leave blank to keep it'
                      : 'Enter your API key',
                  )}
                />
              </SettingRow>
              <div className="connection-row setting-action-row">
                <div className="field-label">
                  {t('Connection check')}
                  <small role="status">
                    {connection ||
                      t(
                        providerDirty
                          ? 'Save model changes before testing the connection.'
                          : 'Checks the model list without generating a response.',
                      )}
                  </small>
                </div>
                <button
                  className="button small"
                  type="button"
                  disabled={
                    !connected || testing || !state.settings.provider.hasApiKey || providerDirty
                  }
                  onClick={() => {
                    setTesting(true);
                    setConnection('');
                    void host
                      .act<{ selectedModelListed: boolean; models: string[] }>('test_connection')
                      .then((result) => {
                        setModels(result?.models ?? []);
                        setConnection(
                          t(
                            result?.selectedModelListed
                              ? 'Connected. Selected model is listed.'
                              : 'Connected, but the selected model is not listed.',
                          ),
                        );
                      })
                      .catch(() => {})
                      .finally(() => setTesting(false));
                  }}
                >
                  {testing ? (
                    <LoaderCircle size={14} className="spin" />
                  ) : (
                    <ShieldCheck size={14} />
                  )}
                  {t(testing ? 'Connecting…' : 'Test connection')}
                </button>
              </div>
              {!!models.length && (
                <SettingRow label="Available models">
                  <select
                    aria-label={t('Available models')}
                    value={settings.provider.model}
                    onChange={(event) => patchProvider({ model: event.target.value })}
                  >
                    {!models.includes(settings.provider.model) && (
                      <option value={settings.provider.model}>{settings.provider.model}</option>
                    )}
                    {models.map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                  </select>
                </SettingRow>
              )}
            </div>
            <div className="advanced-model-fields">
              <h2 className="settings-subheading">{t('Model behavior')}</h2>
              <SettingRow label="API protocol">
                <select
                  aria-label={t('API protocol')}
                  value={settings.provider.api ?? 'openai-completions'}
                  onChange={(event) =>
                    patchProvider({ api: event.target.value as ProviderSettings['api'] })
                  }
                >
                  <option value="openai-completions">OpenAI Chat Completions</option>
                  <option value="openai-responses">OpenAI Responses</option>
                </select>
              </SettingRow>
              <SettingRow
                label="Reasoning effort"
                detail={t(
                  'Choose a level supported by your model. Temperature is omitted when reasoning is enabled.',
                )}
              >
                <select
                  aria-label={t('Reasoning effort')}
                  value={settings.provider.reasoning ?? 'off'}
                  onChange={(event) =>
                    patchProvider({
                      reasoning: event.target.value as ProviderSettings['reasoning'],
                    })
                  }
                >
                  {['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((level) => (
                    <option key={level} value={level}>
                      {t(level)}
                    </option>
                  ))}
                </select>
              </SettingRow>
              <SettingRow label="Context window (tokens)">
                <input
                  type="number"
                  aria-label={t('Context window (tokens)')}
                  min="4096"
                  max="2000000"
                  required
                  value={settings.provider.contextWindow ?? 131072}
                  onChange={(event) => patchProvider({ contextWindow: Number(event.target.value) })}
                />
              </SettingRow>
              <SettingRow label="Maximum output tokens">
                <input
                  type="number"
                  aria-label={t('Maximum output tokens')}
                  min="256"
                  max="65536"
                  required
                  value={settings.provider.maxTokens ?? 8192}
                  onChange={(event) => patchProvider({ maxTokens: Number(event.target.value) })}
                />
              </SettingRow>
              <SettingRow label="Temperature (optional)">
                <input
                  type="number"
                  aria-label={t('Temperature (optional)')}
                  min="0"
                  max="2"
                  step="0.1"
                  placeholder={t('Model default')}
                  value={settings.provider.temperature ?? ''}
                  onChange={(event) =>
                    patchProvider({
                      temperature: event.target.value === '' ? null : Number(event.target.value),
                    })
                  }
                />
              </SettingRow>
              <SettingRow label="Output token parameter">
                <select
                  aria-label={t('Output token parameter')}
                  value={settings.provider.maxTokensField ?? 'max_tokens'}
                  onChange={(event) =>
                    patchProvider({
                      maxTokensField: event.target.value as ProviderSettings['maxTokensField'],
                    })
                  }
                >
                  <option value="max_tokens">max_tokens</option>
                  <option value="max_completion_tokens">max_completion_tokens</option>
                </select>
              </SettingRow>
              <SettingRow
                label="Model accepts images"
                detail={t(
                  'Enable only when your model supports image input. Attachments and Computer Use screenshots are sent to your model service.',
                )}
              >
                <input
                  className="setting-switch"
                  type="checkbox"
                  aria-label={t('Model accepts images')}
                  checked={settings.provider.vision ?? false}
                  onChange={(event) => patchProvider({ vision: event.target.checked })}
                />
              </SettingRow>
              <SettingRow
                label="Automatically compact long context"
                detail={t(
                  'Uses Pi summarization as context fills up. The complete local transcript is preserved.',
                )}
              >
                <input
                  className="setting-switch"
                  type="checkbox"
                  aria-label={t('Automatically compact long context')}
                  checked={settings.provider.autoCompact ?? true}
                  onChange={(event) => patchProvider({ autoCompact: event.target.checked })}
                />
              </SettingRow>
            </div>
          </section>
        )}
        {(category === 'general' || category === 'all') && (
          <section className="preferences-section general-settings">
            <h2>{t('Language')}</h2>
            <SettingRow label="Language" detail={t('App interface language')}>
              <select
                aria-label={t('Language')}
                value={settings.language}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    language: event.target.value as Settings['language'],
                  }))
                }
              >
                <option value="zh">简体中文</option>
                <option value="en">English</option>
              </select>
            </SettingRow>
          </section>
        )}
        {(category === 'tools' || category === 'all') && (
          <section className="preferences-section capability-settings">
            <h2>{t('Built-in tools')}</h2>
            {(
              [
                {
                  id: 'local',
                  label: 'Local files and commands',
                  detail:
                    'Read and edit local files, run commands, and prepare skills and dependencies when no project is selected. Uses your OS access. Selected projects keep their own command permissions.',
                },
                {
                  id: 'office',
                  label: 'Office files',
                  detail: 'Read and create editable documents without extra software.',
                },
                {
                  id: 'browser',
                  label: 'Dedicated browser',
                  detail: 'The browser engine is included in the app and starts only when used.',
                },
                {
                  id: 'computer',
                  label: 'Codex Computer Use',
                  detail:
                    'Use Codex or ChatGPT installed on this computer to operate apps and browsers. Access requires approval for each task.',
                },
              ] as const
            ).map((item) => (
              <SettingRow key={item.id} label={item.label} detail={t(item.detail)}>
                <input
                  className="setting-switch"
                  type="checkbox"
                  aria-label={t(item.label)}
                  checked={
                    item.id === 'local'
                      ? settings.capabilities.local !== false
                      : settings.capabilities[item.id] === true
                  }
                  onChange={(event) =>
                    setSettings((current) => ({
                      ...current,
                      capabilities: { ...current.capabilities, [item.id]: event.target.checked },
                    }))
                  }
                />
              </SettingRow>
            ))}
            <div className="setting-action-row">
              <div className="field-label">
                {t('Computer Use installation')}
                <small>
                  {t(
                    'Requires Windows or macOS, the official Computer Use component, and a model that accepts images.',
                  )}
                </small>
              </div>
              <button
                className="button"
                type="button"
                disabled={!connected || busy || checkingComputer}
                onClick={async () => {
                  setCheckingComputer(true);
                  setComputerStatus(undefined);
                  try {
                    const result = await host.act<ComputerUseStatus>('inspect_computer_use');
                    if (result) setComputerStatus(result);
                  } catch {
                    /* The host displays the actual error. */
                  } finally {
                    setCheckingComputer(false);
                  }
                }}
              >
                {checkingComputer && <LoaderCircle size={15} className="spin" />}
                {t(checkingComputer ? 'Checking installation…' : 'Check installation')}
              </button>
            </div>
            {computerStatus && (
              <div className="connection-result" role="status">
                {t(
                  computerStatus.available
                    ? 'Codex Computer Use installation detected.'
                    : 'Codex Computer Use is not ready.',
                )}
                {computerStatus.error && <p>{t(computerStatus.error)}</p>}
                {computerStatus.available && (
                  <p>
                    {t(
                      'Screen Recording and Accessibility permissions are checked when you use Computer Use. Complete setup in Codex or ChatGPT if prompted.',
                    )}
                  </p>
                )}
              </div>
            )}
            {settings.capabilities.computer && (
              <div className="muted">
                <p>
                  {t(
                    'Computer Use grants a task broad access to your computer, including apps, files and network. It is not an app sandbox. Stop the task to end access.',
                  )}
                </p>
                <p>
                  {t(
                    'Screenshots are sent to your configured model service and saved with the conversation.',
                  )}
                </p>
              </div>
            )}
          </section>
        )}
        {(dirty || saving || category === 'model' || category === 'all') && (
          <div className="settings-save">
            <span>
              {t(
                busy
                  ? 'Wait for the current task before saving settings.'
                  : dirty
                    ? 'Unsaved changes'
                    : 'No changes',
              )}
            </span>
            <button className="button primary" disabled={saving || busy || !dirty} type="submit">
              {saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}
              {t(saving ? 'Saving…' : 'Save settings')}
            </button>
          </div>
        )}
      </form>
      {(category === 'general' || category === 'all') && (
        <UpdatePanel busy={busy} unsaved={providerDirty || generalDirty || toolsDirty} />
      )}
      {(category === 'general' || category === 'all') && (
        <section className="preferences-section desktop-controls">
          <h2>{t('Desktop controls')}</h2>
          <div className="setting-action-row">
            <div className="field-label">
              {t('AI runtime')}
              <small>{t('Local reminders keep running when the AI runtime stops.')}</small>
            </div>
            <button
              className="button small"
              disabled={state.runtime.state === 'stopped' || state.runtime.state === 'busy'}
              onClick={() => {
                void host.act('stop_runtime').catch(() => {});
              }}
            >
              <Power size={14} />
              {t('Stop AI runtime')}
            </button>
          </div>
          <div className="setting-action-row">
            <div className="field-label">
              {t('Application')}
              <small>DLOWAPI · v{state.appVersion ?? '0.3.0'}</small>
            </div>
            <button
              className="button small danger"
              disabled={!native}
              onClick={() => {
                void host.act('quit_app').catch(() => {});
              }}
            >
              {t('Quit application')}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
