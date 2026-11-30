// FROZEN: Pi Web 网页入口。ChatInput 等组件已迁移至桌面主界面。不再投入新功能。
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ChatInput,
  MessageView,
  I18nProvider,
  useI18n,
  type ChatInputHandle,
} from 'pi-web/components';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  ArrowRight,
  FileText,
  Files,
  Globe,
  LoaderCircle,
  MessageCircle,
  Plus,
  ShieldCheck,
  UserRound,
  X,
  FolderCode,
  Settings2,
  RefreshCw,
  PanelLeft,
} from 'lucide-react';
import type { Asset, ProviderSettings } from '@dlow-pet/contracts';
import { useHost } from './use-host';
import { AccountPanel, ApprovalCards, FileCards, FilePreview } from './components/product-panels';
import { WorkspacePanel } from './components/workspace-panel';
import { SettingsPage } from './app';
import { ToolProgress } from './components/tool-progress';
import { WorkspaceNavigation, ConversationWorkspace } from './components/workspace-navigation';
import './i18n';
import 'katex/dist/katex.min.css';
import '../../../vendor/pi-web/upstream.css';
import './styles.css';
import './pi-web.css';

document.documentElement.dataset.view = 'pi-web';

function rawMessage(message: any): any {
  if (message.role === 'assistant')
    return {
      ...message,
      content: message.content.map((part: any) =>
        part.type === 'toolCall'
          ? {
              ...part,
              toolCallId: part.id ?? part.toolCallId,
              toolName: part.name ?? part.toolName,
              input: part.arguments ?? part.input ?? {},
            }
          : part,
      ),
      usage: message.usage ? { ...message.usage, cost: undefined } : undefined,
    };
  return message;
}

function PiWorkbench() {
  const host = useHost();
  const { t } = useTranslation();
  const { setLocale } = useI18n();
  const state = host.state;
  const [tab, setTab] = useState<'chat' | 'workspace' | 'files' | 'account' | 'settings'>('chat');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelSwitching, setModelSwitching] = useState(false);
  const [preview, setPreview] = useState<Asset>();
  const [selected, setSelected] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [raw, setRaw] = useState<any[]>([]);
  const input = useRef<ChatInputHandle>(null);
  const end = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef<{ text: string; session: string; id: string } | undefined>(undefined);
  const session = state?.sessions.find((item) => item.id === state.activeSessionId);
  const workspace = session?.workspace;
  const busy = state?.run?.status === 'running' || state?.run?.status === 'starting';
  const loadFiles = useCallback(
    async (query?: string) => {
      return (
        (await host.act<{ files: string[]; truncated?: boolean }>('workspace_action', {
          sessionId: state?.activeSessionId,
          action: 'workspace_index',
          args: { query },
        })) ?? { files: [] }
      );
    },
    [state?.activeSessionId, workspace?.root, host.act],
  );
  useEffect(() => {
    if (state) setLocale(state.settings.language === 'zh' ? 'zh-CN' : 'en');
  }, [state?.settings.language]);
  useEffect(() => {
    setSelected([]);
    setRaw([]);
  }, [state?.activeSessionId]);
  useEffect(() => {
    if (!state || busy) return;
    let valid = true;
    void host
      .act<any[]>('get_transcript', { sessionId: state.activeSessionId })
      .then((messages) => {
        if (valid) setRaw(messages ?? []);
      })
      .catch(() => {});
    return () => {
      valid = false;
    };
  }, [state?.activeSessionId, busy, session?.messages.length]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [session?.messages.at(-1)?.text, tab]);
  const results = useMemo(
    () =>
      new Map(
        raw
          .filter((message) => message.role === 'toolResult')
          .map((message) => [message.toolCallId, message]),
      ),
    [raw],
  );
  useEffect(() => {
    setModels([]);
  }, [state?.settings.provider.baseUrl]);
  if (!state)
    return (
      <div className="loading">
        <LoaderCircle size={20} className="spin" />
        {host.error || 'Pi Web · DLOWAPI'}
      </div>
    );
  const assets = state.assets.filter((asset) => asset.sessionId === state.activeSessionId);
  const updateProvider = async (patch: Partial<ProviderSettings>) => {
    if (busy || modelSwitching) return;
    setModelSwitching(true);
    try {
      await host.act('save_settings', {
        settings: { ...state.settings, provider: { ...state.settings.provider, ...patch } },
        apiKey: null,
      });
    } catch {
      /* Host displays the error. */
    } finally {
      setModelSwitching(false);
    }
  };
  const loadModels = async () => {
    setModelLoading(true);
    try {
      const result = await host.act<{ models: string[] }>('test_connection');
      setModels(result?.models ?? []);
    } catch {
      /* Host displays the error. */
    } finally {
      setModelLoading(false);
    }
  };
  const upload = async (files: File[]) => {
    if (files.length > 4) {
      host.setError(t('Select up to four files, 8 MiB each, then describe what to change.'));
      return;
    }
    setUploading(true);
    try {
      const ids: string[] = [];
      for (const file of files) {
        if (file.size > 8 * 1024 * 1024) throw new Error('File exceeds 8 MiB');
        const encoded = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error('Cannot read the selected file'));
          reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
          reader.readAsDataURL(file);
        });
        const asset = await host.act<Asset>('upload_asset', {
          sessionId: state.activeSessionId,
          name: file.name,
          dataBase64: encoded,
        });
        if (asset) ids.push(asset.id);
      }
      setSelected(ids);
      setTab('chat');
    } catch (error) {
      host.setError(String(error));
    } finally {
      setUploading(false);
    }
  };
  const send = async (text: string) => {
    if (busy || sending) return;
    if (!state.settings.provider.hasApiKey) {
      host.setError(t('Configure your model service to start a real conversation.'));
      input.current?.setText(text);
      return;
    }
    if (
      !request.current ||
      request.current.text !== text ||
      request.current.session !== state.activeSessionId
    )
      request.current = { text, session: state.activeSessionId, id: crypto.randomUUID() };
    setSending(true);
    try {
      await host.act('send_message', {
        sessionId: state.activeSessionId,
        message: text,
        requestId: request.current.id,
        attachmentIds: selected,
      });
      setSelected([]);
      request.current = undefined;
    } catch {
      input.current?.setText(text);
    } finally {
      setSending(false);
    }
  };
  return (
    <div className={`pi-shell ${sidebarOpen ? 'session-sidebar-open' : ''}`}>
      {sidebarOpen && (
        <button
          className="session-sidebar-backdrop"
          aria-label={t('Close sidebar')}
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside className="pi-sidebar">
        <a
          className="brand"
          href="#"
          onClick={(event) => {
            event.preventDefault();
            setTab('chat');
          }}
        >
          <span className="brand-mark">
            <img src="/brand.png" alt="DLOWAPI" />
          </span>
          <span>
            DLOWAPI<small>Pi Web · 0.19.0</small>
          </span>
        </a>

        <WorkspaceNavigation
          host={host}
          onConversation={() => {
            setTab('chat');
            input.current?.setText('');
            setSidebarOpen(false);
          }}
        />
        <nav>
          {[
            { id: 'chat', label: 'Conversations', icon: MessageCircle },
            { id: 'workspace', label: 'Workspace', icon: FolderCode },
            { id: 'files', label: 'Files', icon: Files },
            { id: 'account', label: 'Account', icon: UserRound },
            { id: 'settings', label: 'Settings', icon: Settings2 },
          ].map((item) => (
            <button
              key={item.id}
              className={`nav-item ${tab === item.id ? 'active' : ''}`}
              onClick={() => {
                setTab(item.id as typeof tab);
                setSidebarOpen(false);
              }}
            >
              <item.icon size={17} />
              <span>{t(item.label)}</span>
            </button>
          ))}
        </nav>
        <footer>
          <span>
            <ShieldCheck size={14} />
            {t('Saved locally')}
          </span>
          <small>DLOWAPI</small>
        </footer>
      </aside>
      <div className="pi-main">
        <header className="topbar">
          <div>
            <button
              className="icon-button sidebar-mobile-toggle"
              aria-label={t('Open sidebar')}
              onClick={() => setSidebarOpen(true)}
            >
              <PanelLeft size={18} />
            </button>
            <Globe size={15} />
            <span>Pi Web</span>
            <ArrowRight size={12} />
            <strong>
              {(tab === 'chat' ? session?.title : undefined) ||
                t(
                  tab === 'chat'
                    ? 'Conversations'
                    : tab === 'files'
                      ? 'Files'
                      : tab === 'workspace'
                        ? 'Workspace'
                        : tab === 'settings'
                          ? 'Settings'
                          : 'Account',
                )}
            </strong>
          </div>
          <span className={`runtime-pill ${state.runtime.state}`}>
            <span className="status-dot" />
            {t(
              state.runtime.state === 'busy'
                ? 'Working'
                : state.runtime.state === 'stopped'
                  ? 'Stopped'
                  : 'Ready',
            )}
          </span>
        </header>
        {tab === 'chat' ? (
          <div className="pi-chat">
            <ConversationWorkspace host={host} onInspect={() => setTab('workspace')} />
            <ApprovalCards host={host} />
            <div className="pi-transcript" aria-live="polite">
              {!session?.messages.length && (
                <div className="pi-welcome">
                  <img src="/brand.png" alt="DLOWAPI" />
                  <span className="eyebrow">DLOW PET × PI WEB</span>
                  <h1>{t('What would you like to work on?')}</h1>
                  <p>{t('Explore a project, work with documents, or ask a question.')}</p>
                  <div>
                    <button onClick={() => setTab('workspace')}>
                      <FolderCode size={17} />
                      {t('Open project folder')}
                    </button>
                    <button onClick={() => fileInput.current?.click()}>
                      <Files size={17} />
                      {t('Add files')}
                    </button>
                    <button
                      onClick={() =>
                        input.current?.setText(
                          t(
                            'Help me read a web page. Ask me for its address and what I want to learn.',
                          ),
                        )
                      }
                    >
                      <Globe size={17} />
                      {t('Read a web page')}
                    </button>
                  </div>
                </div>
              )}
              {!busy && raw.length
                ? raw
                    .filter((message) => message.role !== 'toolResult')
                    .slice(-60)
                    .map((message, index) => (
                      <MessageView
                        key={`${state.activeSessionId}-${index}`}
                        message={rawMessage(message)}
                        toolResults={results}
                        sessionId={state.activeSessionId}
                      />
                    ))
                : session?.messages.slice(-60).map((message) =>
                    message.role === 'tool' ? (
                      <details key={message.id} className="pi-tool-receipt">
                        <summary>
                          <ShieldCheck size={14} />
                          {t('Local tool')}
                        </summary>
                        <pre>{message.text}</pre>
                      </details>
                    ) : (
                      <MessageView
                        key={message.id}
                        message={
                          message.role === 'user'
                            ? { role: 'user', content: message.text, timestamp: message.createdAt }
                            : {
                                role: 'assistant',
                                content: [{ type: 'text', text: message.text }],
                                timestamp: message.createdAt,
                                stopReason: message.status === 'failed' ? 'error' : 'stop',
                                errorMessage:
                                  message.status === 'failed' ? message.text : undefined,
                              }
                        }
                        isStreaming={message.status === 'streaming'}
                        sessionId={state.activeSessionId}
                      />
                    ),
                  )}
              <div ref={end} />
            </div>
            <div className="pi-composer-wrap">
              <ToolProgress host={host} />
              {state.run?.sessionId === state.activeSessionId && state.run.error && (
                <div className="run-error">{state.run.error}</div>
              )}
              <FileCards
                host={host}
                assets={assets.filter((asset) => asset.kind === 'artifact').slice(0, 2)}
                onPreview={setPreview}
              />
              {!!selected.length && (
                <div className="selected-files">
                  {selected.map((id) => {
                    const asset = assets.find((asset) => asset.id === id);
                    return asset ? (
                      <button key={id} onClick={() => setPreview(asset)}>
                        <FileText size={12} />
                        {asset.name}
                      </button>
                    ) : null;
                  })}
                  <button aria-label={t('Remove selected files')} onClick={() => setSelected([])}>
                    <X size={12} />
                  </button>
                </div>
              )}
              <div className="pi-composer-box">
                <ChatInput
                  ref={input}
                  onSend={(text) => {
                    void send(text);
                  }}
                  onAbort={() => {
                    void host.act('cancel_run').catch(() => {});
                  }}
                  isStreaming={!!busy || sending}
                  hostManaged
                  ariaLabel={t('Message')}
                  placeholder={t('Explore a project, work with documents, or ask a question.')}
                  draftKey={`dlow-${state.activeSessionId}`}
                  cwd={workspace?.root ?? null}
                  onLoadFileIndex={loadFiles}
                  model={{ provider: 'dlow-compatible', modelId: state.settings.provider.model }}
                  modelList={[...new Set([state.settings.provider.model, ...models])].map((id) => ({
                    id,
                    name: id,
                    provider: 'dlow-compatible',
                    providerName: 'Model service',
                  }))}
                  onModelChange={(_provider, model) => {
                    void updateProvider({ model });
                  }}
                  modelSwitching={modelSwitching || !!busy}
                  thinkingLevel={state.settings.provider.reasoning ?? 'off'}
                  availableThinkingLevels={[
                    'off',
                    'minimal',
                    'low',
                    'medium',
                    'high',
                    'xhigh',
                    'max',
                  ]}
                  onThinkingLevelChange={(level) => {
                    void updateProvider({
                      reasoning: (level === 'auto'
                        ? 'off'
                        : level) as ProviderSettings['reasoning'],
                    });
                  }}
                  inputHistory={session?.messages
                    .filter((message) => message.role === 'user')
                    .map((message) => message.text)
                    .reverse()}
                  onCompact={() => {
                    void send('/compact');
                  }}
                  onBuiltinCommand={async (message) => {
                    const name = message.trim();
                    if (name === '/settings' || name === '/model') {
                      setTab('settings');
                      return { handled: true };
                    }
                    if (name === '/workspace') {
                      setTab('workspace');
                      return { handled: true };
                    }
                    if (name === '/new') {
                      await host.act('create_session', { workspaceId: workspace?.id ?? null });
                      return { handled: true };
                    }
                    if (name === '/compact') {
                      await send('/compact');
                      return { handled: true };
                    }
                    return { handled: false };
                  }}
                  onAttachFiles={(files) => {
                    void upload(files);
                  }}
                  onLoadSlashCommands={async () => []}
                />
              </div>
              <div className="pi-composer-note">
                <button
                  className="pi-attach"
                  disabled={modelLoading || !state.settings.provider.hasApiKey}
                  onClick={() => void loadModels()}
                >
                  <RefreshCw size={13} className={modelLoading ? 'spin' : ''} />
                  {t('Refresh models')}
                </button>
                <span className="pi-keyboard-hint">
                  {t('Enter to send · Shift+Enter for a new line')}
                </span>
                <span>{state.settings.provider.model}</span>
              </div>
            </div>
          </div>
        ) : (
          <main className="page" hidden={tab === 'workspace'}>
            {tab === 'settings' ? (
              <SettingsPage host={host} onSaved={() => setTab('chat')} />
            ) : tab === 'account' ? (
              <AccountPanel host={host} />
            ) : (
              <>
                <div className="page-heading">
                  <div>
                    <div className="eyebrow">{t('Files and outputs')}</div>
                    <h1>{t('Real files. Ready to use.')}</h1>
                    <p>
                      {t(
                        'Read and edit Word, Excel and PowerPoint files without installing Office. Originals stay untouched.',
                      )}
                    </p>
                  </div>
                  <button
                    className="button primary"
                    disabled={uploading}
                    onClick={() => fileInput.current?.click()}
                  >
                    <Plus size={15} />
                    {t('Add files')}
                  </button>
                </div>
                <FileCards host={host} assets={assets} onPreview={setPreview} />
                {!assets.length && (
                  <div className="empty-large">
                    <Files size={30} />
                    <h3>{t('Bring a document. Leave with a result.')}</h3>
                  </div>
                )}
              </>
            )}
          </main>
        )}
        <main className="page" hidden={tab !== 'workspace'}>
          <WorkspacePanel
            key={state.activeSessionId}
            host={host}
            onChat={(prompt) => {
              setTab('chat');
              if (prompt) setTimeout(() => input.current?.setText(prompt), 0);
            }}
          />
        </main>
      </div>
      <input
        ref={fileInput}
        type="file"
        multiple
        accept=".txt,.md,.csv,.json,.docx,.xlsx,.pptx"
        hidden
        onChange={(event) => {
          void upload(Array.from(event.target.files ?? []));
          event.target.value = '';
        }}
      />
      {preview && <FilePreview host={host} asset={preview} onClose={() => setPreview(undefined)} />}
      {host.error && (
        <div className="error-toast" role="alert">
          <ShieldCheck size={18} />
          <p>{t(host.error)}</p>
          <button className="icon-button" aria-label={t('Close')} onClick={() => host.setError('')}>
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <PiWorkbench />
    </I18nProvider>
  </React.StrictMode>,
);
