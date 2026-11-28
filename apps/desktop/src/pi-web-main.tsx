import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatInput, MessageView, I18nProvider, useI18n } from 'pi-web/components';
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
} from 'lucide-react';
import type { Asset } from '@dlow-pet/contracts';
import { useHost } from './use-host';
import { AccountPanel, ApprovalCards, FileCards, FilePreview } from './components/product-panels';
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
  const [tab, setTab] = useState<'chat' | 'files' | 'account'>('chat');
  const [preview, setPreview] = useState<Asset>();
  const [selected, setSelected] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [raw, setRaw] = useState<any[]>([]);
  const input = useRef<{ setText: (value: string) => void } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef<{ text: string; session: string; id: string } | undefined>(undefined);
  const session = state?.sessions.find((item) => item.id === state.activeSessionId);
  const busy = state?.run?.status === 'running' || state?.run?.status === 'starting';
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
  if (!state)
    return (
      <div className="loading">
        <LoaderCircle size={20} className="spin" />
        {host.error || 'Pi Web · Dlow Pet'}
      </div>
    );
  const assets = state.assets.filter((asset) => asset.sessionId === state.activeSessionId);
  const upload = async (files: File[]) => {
    if (files.length > 4) {
      host.setError(t('Select up to four files, 8 MiB each, then tell Bear what to change.'));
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
    <div className="pi-shell">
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
            <img src="/brand.svg" alt="" />
          </span>
          <span>
            Dlow Pet<small>Pi Web · 0.19.0</small>
          </span>
        </a>
        <button
          className="new-chat"
          onClick={() => {
            void host
              .act('create_session')
              .then(() => {
                setTab('chat');
                input.current?.setText('');
              })
              .catch(() => {});
          }}
        >
          <Plus size={16} />
          {t('New conversation')}
          <ArrowRight size={14} />
        </button>
        <nav>
          {[
            { id: 'chat', label: 'Conversations', icon: MessageCircle },
            { id: 'files', label: 'Files', icon: Files },
            { id: 'account', label: 'Account', icon: UserRound },
          ].map((item) => (
            <button
              key={item.id}
              className={`nav-item ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id as typeof tab)}
            >
              <item.icon size={17} />
              <span>{t(item.label)}</span>
            </button>
          ))}
        </nav>
        <div className="pi-session-title">{t('Saved conversations')}</div>
        <div className="pi-session-list">
          {state.sessions.map((item) => (
            <button
              key={item.id}
              className={item.id === state.activeSessionId ? 'selected' : ''}
              onClick={() => {
                void host
                  .act('select_session', { id: item.id })
                  .then(() => setTab('chat'))
                  .catch(() => {});
              }}
            >
              <MessageCircle size={13} />
              <span>{item.title || t('New conversation')}</span>
            </button>
          ))}
        </div>
        <footer>
          <span>
            <ShieldCheck size={14} />
            {t('Saved locally')}
          </span>
          <small>Dlow Pet</small>
        </footer>
      </aside>
      <div className="pi-main">
        <header className="topbar">
          <div>
            <Globe size={15} />
            <span>Pi Web</span>
            <ArrowRight size={12} />
            <strong>
              {session?.title ||
                t(tab === 'chat' ? 'Conversations' : tab === 'files' ? 'Files' : 'Account')}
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
            <ApprovalCards host={host} />
            <div className="pi-transcript" aria-live="polite">
              {!session?.messages.length && (
                <div className="pi-welcome">
                  <img src="/brand.svg" alt="" />
                  <span className="eyebrow">DLOW PET × PI WEB</span>
                  <h1>{t('A place to think together.')}</h1>
                  <p>{t('Send a thought, a question, or something you want to remember.')}</p>
                  <div>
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
                  compact
                  hostManaged
                  ariaLabel={t('Message')}
                  placeholder={t('Send a thought, a question, or something you want to remember.')}
                  draftKey={`dlow-${state.activeSessionId}`}
                  cwd={null}
                  onAttachFiles={(files) => {
                    void upload(files);
                  }}
                  onLoadSlashCommands={async () => []}
                />
              </div>
              <div className="pi-composer-note">
                <button
                  className="pi-attach"
                  disabled={uploading || !!busy}
                  onClick={() => fileInput.current?.click()}
                >
                  <Plus size={13} />
                  {uploading ? t('Reading file…') : t('Add files')}
                </button>
                <span className="pi-keyboard-hint">
                  {t('Enter to send · Shift+Enter for a new line')}
                </span>
                <span>{state.settings.provider.model}</span>
              </div>
            </div>
          </div>
        ) : (
          <main className="page">
            {tab === 'account' ? (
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
