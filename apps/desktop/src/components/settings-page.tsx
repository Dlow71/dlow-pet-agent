import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Languages, LoaderCircle, Monitor, Power, ShieldCheck } from 'lucide-react';
import type { ComputerUseStatus, ProviderSettings, Settings } from '@dlow-pet/contracts';
import { native, webWorkbench } from '../host';
import { UpdatePanel } from './update-panel';
import { AccessModeControl } from './access-mode-control';
import type { Host } from '../use-host';

export type SettingsCategory = 'general' | 'appearance' | 'model' | 'tools' | 'account' | 'skills' | 'mcp';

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
  const enableImages = settings.capabilities.computer && settings.provider.vision && !state.settings.provider.vision;
  const toolsDirty = enableImages || Object.keys(settings.capabilities).some(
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
    const includesModel = false;
    const next = {
      ...state.settings,
      ...(includesModel
        ? { provider: { ...settings.provider, hasApiKey: state.settings.provider.hasApiKey } }
        : {}),
      ...(category === 'general' || category === 'all' ? { language: settings.language } : {}),
      ...(category === 'tools' || category === 'all'
        ? {
            capabilities: settings.capabilities,
            ...(enableImages ? {
              provider: {
                ...state.settings.provider,
                vision: true,
                ...(state.settings.provider.configurationMode === 'smart'
                  ? { overrides: { ...state.settings.provider.overrides, vision: true } }
                  : {}),
              },
            } : {}),
          }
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
  if (category === 'appearance' || category === 'account' || category === 'skills' || category === 'model' || category === 'mcp') return null;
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
        {(category === 'general' || category === 'all') && (
          <section className="preferences-section general-settings">
            <h2><Languages size={17} aria-hidden="true" />{t('Interface')}</h2>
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
            <h2><ShieldCheck size={17} aria-hidden="true" />{t('Permissions')}</h2>
            <div className="setting-action-row">
              <div className="field-label">{t('Access mode')}<small>{t('Applies to all conversations. Changes take effect on the next task.')}</small></div>
              <AccessModeControl host={host} disabled={saving} />
            </div>
            {(
              [
                {
                  id: 'local',
                  label: 'Local files and commands',
                  detail:
                    'Read and edit local files, run commands, and prepare skills and dependencies when no project is selected. Uses your OS access. Selected projects keep their own command permissions.',
                },
                {
                  id: 'subagents',
                  label: 'Collaborating agents',
                  detail: 'Delegate independent analysis and reviews to up to three assistants. They share the current model and can only read the selected project. Additional model requests use your provider quota.',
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
                { id: 'canvas', label: 'Canvas creative tools', detail: 'Generate images in your connected Canvas workspace and bring the actual results back to this conversation.' },
                {
                  id: 'computer',
                  label: 'Codex Computer Use',
                  detail:
                    'Use Codex or ChatGPT installed on this computer to operate apps and browsers. Access requires approval for each task.',
                },
              ] as const
            ).map((item) => (
              <SettingRow key={item.id} label={item.label} detail={t(item.id === 'local' && state.settings.accessMode === 'full' ? 'Enabled by Full access. Your previous setting is restored when you switch back.' : item.detail)}>
                <input
                  className="setting-switch"
                  type="checkbox"
                  aria-label={t(item.label)}
                  checked={
                    item.id === 'local' && state.settings.accessMode === 'full' ? true :
                    (item.id === 'local' || item.id === 'subagents')
                      ? settings.capabilities[item.id] !== false
                      : settings.capabilities[item.id] === true
                  }
                  disabled={item.id === 'local' && state.settings.accessMode === 'full'}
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
            {settings.capabilities.computer && !state.settings.provider.vision && (
              <SettingRow label="Enable image input for the current model"
                detail={t('Computer Use requires a vision model. Screenshots will be sent to {{model}}.', { model: state.settings.provider.model })}>
                <input type="checkbox" className="setting-switch" aria-label={t('Enable image input for the current model')}
                  checked={!!settings.provider.vision} onChange={event => patchProvider({ vision: event.target.checked })} />
              </SettingRow>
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
        {(dirty || saving || category === 'all') && (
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
          <h2><Monitor size={17} aria-hidden="true" />{t('Desktop controls')}</h2>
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
              <small>Waven · by DlowAPI · v{state.appVersion ?? '0.3.0'}</small>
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
