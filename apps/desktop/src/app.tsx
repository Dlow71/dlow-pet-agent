import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bell,
  Check,
  CheckCheck,
  ChevronRight,
  CircleHelp,
  Clock3,
  Coffee,
  Command,
  Ellipsis,
  Expand,
  Home,
  Leaf,
  LoaderCircle,
  MessageCircle,
  Minus,
  Palette,
  Plus,
  Power,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Sun,
  X,
  Files,
  UserRound,
  Paperclip,
  Globe,
} from 'lucide-react';
import type { Reminder, Settings, Asset } from '@dlow-pet/contracts';
import { FileCards, FilePreview, ApprovalCards, AccountPanel } from './components/product-panels';
import { PetCanvas } from './components/pet-canvas';
import { native } from './host';
import { useHost, type Host } from './use-host';

type Tab = 'overview' | 'chat' | 'files' | 'account' | 'reminders' | 'appearance' | 'settings';
const navigation = [
  { id: 'overview', label: 'Overview', icon: Home },
  { id: 'chat', label: 'Conversations', icon: MessageCircle },
  { id: 'files', label: 'Files', icon: Files },
  { id: 'account', label: 'Account', icon: UserRound },
  { id: 'reminders', label: 'Reminders', icon: Bell },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'settings', label: 'Settings', icon: Settings2 },
] as const;
const runtimeLabels = {
  stopped: 'Stopped',
  starting: 'Starting',
  ready: 'Ready',
  busy: 'Working',
  failed: 'Failed',
} as const;

function IconButton({
  label,
  children,
  onClick,
  className = '',
  disabled = false,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`icon-button ${className}`}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

function formatDate(timestamp: number, language: string, full = false): string {
  return new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(full ? { timeZoneName: 'short' as const } : {}),
  }).format(timestamp);
}

export function App() {
  const host = useHost();
  const view = new URLSearchParams(location.search).get('view') ?? 'workbench';
  const { t } = useTranslation();
  if (!host.state)
    return (
      <div className="loading">
        <LoaderCircle className="spin" />
        {host.error || 'Dlow Pet'}
      </div>
    );
  return (
    <>
      {view === 'pet' ? <Pet host={host} /> : <Workbench host={host} panel={view === 'panel'} />}
      {host.error && (
        <div className="error-toast" role="alert">
          <CircleHelp size={19} />
          <div>
            <strong>{t('Something went wrong')}</strong>
            <p>{t(host.error)}</p>
          </div>
          <IconButton label={t('Dismiss')} onClick={() => host.setError('')}>
            <X size={16} />
          </IconButton>
        </div>
      )}
    </>
  );
}

function Workbench({ host, panel }: { host: Host; panel: boolean }) {
  const { t } = useTranslation();
  const state = host.state!;
  const [tab, setTab] = useState<Tab>(panel ? 'chat' : 'overview');
  const [reminderOpen, setReminderOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [toast, setToast] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [previewFile, setPreviewFile] = useState<Asset>();
  const [importing, setImporting] = useState(false);
  useEffect(() => setSelectedFiles([]), [state.activeSessionId]);
  const chooseFiles = async () => {
    setImporting(true);
    try {
      const files = await host.act<Asset[]>('choose_files', { sessionId: state.activeSessionId });
      if (files?.length) {
        setSelectedFiles(files.map((file) => file.id));
        setTab('chat');
      }
    } catch {
    } finally {
      setImporting(false);
    }
  };
  const pending = state.reminders.filter(
    (reminder) => reminder.status === 'pending' || reminder.status === 'due',
  );
  const busy = state.run?.status === 'running' || state.run?.status === 'starting';
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 3200);
    return () => clearTimeout(timer);
  }, [toast]);
  const startPrompt = (text: string) => {
    setDraft(t(text));
    setTab('chat');
  };
  const newConversation = async () => {
    try {
      await host.act('create_session');
      setDraft('');
      setTab('chat');
    } catch {
      /* Host displays the error. */
    }
  };
  return (
    <div className={`app-shell ${panel ? 'compact-shell' : ''}`}>
      {!panel && (
        <aside className="sidebar">
          <a
            href="#"
            className="brand"
            onClick={(event) => {
              event.preventDefault();
              setTab('overview');
            }}
          >
            <span className="brand-mark">
              <img src="/brand.svg" alt="" />
            </span>
            <span>
              Dlow Pet<small>{t('Your desktop companion')}</small>
            </span>
          </a>
          <button className="new-chat" onClick={() => void newConversation()}>
            <Plus size={17} />
            {t('New conversation')}
            <span>↗</span>
          </button>
          <nav aria-label={t('Main navigation')}>
            {navigation.map((item) => (
              <button
                key={item.id}
                className={`nav-item ${tab === item.id ? 'active' : ''}`}
                aria-label={t(item.label)}
                onClick={() => setTab(item.id)}
              >
                <item.icon size={18} />
                <span>{t(item.label)}</span>
                {item.id === 'reminders' && pending.length > 0 && (
                  <span className="count">{pending.length}</span>
                )}
              </button>
            ))}
          </nav>
          <div className="sidebar-history">
            <div className="eyebrow">{t('Saved conversations')}</div>
            {state.sessions
              .filter((session) => session.messages.length)
              .slice(0, 5)
              .map((session) => (
                <button
                  key={session.id}
                  className={`history-item ${state.activeSessionId === session.id && tab === 'chat' ? 'selected' : ''}`}
                  onClick={() => {
                    void host
                      .act('select_session', { id: session.id })
                      .then(() => setTab('chat'))
                      .catch(() => {});
                  }}
                >
                  <MessageCircle size={13} />
                  <span>{session.title || t('New conversation')}</span>
                </button>
              ))}
          </div>
          <div className="sidebar-footer">
            <div className="local-badge">
              <ShieldCheck size={16} />
              <span>{t('Saved locally')}</span>
              <span className="status-dot" />
            </div>
            <small>v0.2.0 · Alpha</small>
          </div>
        </aside>
      )}
      <div className="workspace">
        {!native && (
          <div className="preview-banner">
            <CircleHelp size={14} />
            {t('Browser preview · AI and native desktop controls require the desktop app.')}
          </div>
        )}
        <header className="topbar">
          <div>
            {panel ? (
              <>
                <img className="tiny-brand" src="/brand.svg" alt="" />
                <strong>Dlow Pet</strong>
              </>
            ) : (
              <>
                <span>Dlow Pet</span>
                <ChevronRight size={14} />
                <strong>{t(navigation.find((item) => item.id === tab)!.label)}</strong>
              </>
            )}
          </div>
          <div className="topbar-right">
            <span className={`runtime-pill ${state.runtime.state}`}>
              <span className="status-dot" />
              {t(runtimeLabels[state.runtime.state])}
            </span>
            {panel ? (
              <IconButton
                label={t('Open workbench')}
                onClick={() => {
                  void host.act('open_web_workbench').catch(() => {});
                }}
              >
                <Expand size={16} />
              </IconButton>
            ) : (
              <button
                className="button small"
                disabled={!native}
                onClick={() => {
                  void host.act('open_web_workbench').catch(() => {});
                }}
              >
                <Globe size={14} />
                {t('Open Pi Web')}
              </button>
            )}
            {!panel && (
              <span className="local-label">
                <Leaf size={14} />
                {t('Saved locally')}
              </span>
            )}
          </div>
        </header>
        <main className={`page page-${tab}`}>
          {tab !== 'chat' && <ApprovalCards host={host} />}
          {tab === 'overview' && (
            <>
              <div className="page-intro">
                <div className="eyebrow">
                  <span className="small-line" />
                  {t('Local first. A little more at ease.')}
                </div>
                <h1>
                  {t('A little companion.')}
                  <br />
                  <span>{t('A little less on your mind.')}</span>
                </h1>
                <p>{t('Talk it through, set a reminder, or simply keep each other company.')}</p>
                <div className="intro-actions">
                  <button className="button primary" onClick={() => setTab('chat')}>
                    <MessageCircle size={16} />
                    {t('Talk to Bear')}
                    <ArrowRight size={16} />
                  </button>
                  <button className="button" onClick={() => setReminderOpen(true)}>
                    <Plus size={16} />
                    {t('Add reminder')}
                  </button>
                </div>
              </div>
              <div className="overview-grid">
                <section className="companion-card">
                  <div className="card-topline">
                    <span className="eyebrow">{t('Your companion')}</span>
                    <span className="soft-label">
                      <span className="status-dot" />
                      {t('Here with you')}
                    </span>
                  </div>
                  <div className="companion-stage">
                    <span className="stage-orbit orbit-one" />
                    <span className="stage-orbit orbit-two" />
                    <span className="stage-spark spark-one">✦</span>
                    <span className="stage-spark spark-two">✧</span>
                    <PetCanvas size={132} still={state.settings.reducedMotion} />
                    <span className="stage-ground" />
                  </div>
                  <div className="companion-caption">
                    <div>
                      <h2>
                        {t('White Bear')}
                        <span>01</span>
                      </h2>
                      <p>{t('A quiet little presence on your desktop.')}</p>
                    </div>
                    <IconButton label={t('Appearance')} onClick={() => setTab('appearance')}>
                      <ArrowRight size={18} />
                    </IconButton>
                  </div>
                </section>
                <div className="overview-side">
                  <section className="card upcoming-card">
                    <div className="section-heading">
                      <h2>
                        <Clock3 size={17} />
                        {t('Up next')}
                      </h2>
                      <button className="text-button" onClick={() => setTab('reminders')}>
                        {t('View all')}
                        <ArrowRight size={13} />
                      </button>
                    </div>
                    {pending.length ? (
                      <ReminderRows reminders={pending.slice(0, 2)} host={host} compact />
                    ) : (
                      <div className="empty-upcoming">
                        <span className="empty-icon">
                          <Sun size={24} strokeWidth={1.4} />
                        </span>
                        <h3>{t('Nothing to rush for.')}</h3>
                        <p>{t('Set a reminder and let Bear keep an eye on the time.')}</p>
                        <button className="text-button" onClick={() => setReminderOpen(true)}>
                          <Plus size={14} />
                          {t('Add reminder')}
                        </button>
                      </div>
                    )}
                  </section>
                  <section className="runtime-card">
                    <span className="runtime-icon">
                      <Command size={19} />
                    </span>
                    <div>
                      <h3>
                        {t('AI runtime')}
                        <span className={`runtime-text ${state.runtime.state}`}>
                          {t(runtimeLabels[state.runtime.state])}
                        </span>
                      </h3>
                      <p>
                        {t('Starts when needed')} · {t('No background model calls')}
                      </p>
                    </div>
                    <span className="quiet-indicator" />
                  </section>
                </div>
              </div>
              <section className="quick-section">
                <div className="section-heading">
                  <h2>{t('Start with something small')}</h2>
                  <span className="eyebrow">A LITTLE HELP</span>
                </div>
                <div className="quick-grid">
                  {[
                    {
                      icon: Coffee,
                      label: 'A reminder to take a break',
                      prompt: 'Remind me to take a break in one minute.',
                    },
                    {
                      icon: Sparkles,
                      label: 'Polish a piece of writing',
                      prompt:
                        'I have a piece of writing I would like you to polish. Ask me to paste it.',
                    },
                    {
                      icon: MessageCircle,
                      label: 'Talk through an idea',
                      prompt:
                        'Help me think through an idea. Start by asking what I am working on.',
                    },
                  ].map((item) => (
                    <button
                      key={item.label}
                      className="quick-card"
                      onClick={() => startPrompt(item.prompt)}
                    >
                      <item.icon size={19} />
                      <span>{t(item.label)}</span>
                      <ArrowUp size={14} className="diagonal-arrow" />
                    </button>
                  ))}
                </div>
              </section>
              <footer className="page-footer">
                <span>
                  <ShieldCheck size={13} />
                  {t('Runs without AI')}
                </span>
                <span>{t('Prototype · macOS verification in progress')}</span>
              </footer>
            </>
          )}
          {tab === 'chat' && (
            <Chat
              host={host}
              draft={draft}
              setDraft={setDraft}
              openSettings={() => setTab('settings')}
              busy={busy}
              selectedFiles={selectedFiles}
              clearFiles={() => setSelectedFiles([])}
              chooseFiles={() => void chooseFiles()}
              importing={importing}
              onPreview={setPreviewFile}
            />
          )}
          {tab === 'files' && (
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
                  disabled={!native || importing}
                  onClick={() => void chooseFiles()}
                >
                  {importing ? (
                    <LoaderCircle size={15} className="spin" />
                  ) : (
                    <Paperclip size={15} />
                  )}{' '}
                  {t('Add files')}
                </button>
              </div>
              <FileCards
                host={host}
                assets={state.assets.filter((file) => file.sessionId === state.activeSessionId)}
                onPreview={setPreviewFile}
              />
              {!state.assets.some((file) => file.sessionId === state.activeSessionId) && (
                <div className="empty-large">
                  <Files size={32} />
                  <h3>{t('Bring a document. Leave with a result.')}</h3>
                  <p>{t('Select up to four files, 8 MiB each, then tell Bear what to change.')}</p>
                </div>
              )}
              <p className="fine-print">DOCX · XLSX · PPTX · TXT · MD · CSV · JSON</p>
            </>
          )}
          {tab === 'account' && <AccountPanel host={host} />}
          {tab === 'reminders' && (
            <>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">LITTLE THINGS, REMEMBERED</div>
                  <h1>{t('A little help remembering.')}</h1>
                  <p>
                    {t(
                      'Reminders stay on this device and work while the app is running, even with AI off.',
                    )}
                  </p>
                </div>
                <button className="button primary" onClick={() => setReminderOpen(true)}>
                  <Plus size={16} />
                  {t('Add reminder')}
                </button>
              </div>
              <div className="reminder-summary">
                <span className="stat-number">{pending.length}</span>
                <div>
                  {t('Pending reminders')}
                  <small>{t('Saved locally')}</small>
                </div>
                <div className="summary-divider" />
                <CheckCheck size={22} />
                <div>
                  {state.reminders.filter((item) => item.status === 'completed').length}
                  <small>{t('Completed')}</small>
                </div>
              </div>
              <section className="card reminders-card">
                {state.reminders.length ? (
                  <ReminderRows reminders={state.reminders} host={host} />
                ) : (
                  <div className="empty-large">
                    <Bell size={33} strokeWidth={1.3} />
                    <h3>{t('Nothing to rush for.')}</h3>
                    <p>{t('Set a reminder and let Bear keep an eye on the time.')}</p>
                  </div>
                )}
              </section>
              <p className="fine-print">
                <CircleHelp size={14} />
                {t('The app must be running. Missed reminders appear when you return.')}
              </p>
            </>
          )}
          {tab === 'appearance' && (
            <>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">A FAMILIAR FACE</div>
                  <h1>{t('Same companion, a different look.')}</h1>
                  <p>{t('Appearance never changes your conversations or reminders.')}</p>
                </div>
              </div>
              <div className="appearance-grid">
                <section className="skin-card selected">
                  <div className="skin-preview">
                    <PetCanvas size={120} still={state.settings.reducedMotion} />
                    <span className="skin-current">
                      <Check size={12} />
                      {t('Current')}
                    </span>
                  </div>
                  <h2>
                    {t('White Bear')}
                    <span className="soft-label">{t('Built in')}</span>
                  </h2>
                  <p>{t('Smooth illustration · 4-frame idle')}</p>
                </section>
                <section className="skin-card future-skin">
                  <span className="future-plus">
                    <Plus size={26} />
                  </span>
                  <h3>{t('More looks, later')}</h3>
                  <p>{t('Skin import is planned for the next milestone.')}</p>
                </section>
              </div>
              <section className="card appearance-settings">
                <label className="range-setting">
                  <span>
                    {t('Size')}
                    <small>{state.settings.petSize}px</small>
                  </span>
                  <input
                    type="range"
                    min="100"
                    max="200"
                    step="10"
                    value={state.settings.petSize}
                    onChange={(event) => {
                      void host
                        .act('save_settings', {
                          settings: { ...state.settings, petSize: Number(event.target.value) },
                          apiKey: null,
                        })
                        .catch(() => {});
                    }}
                  />
                </label>
                <label className="toggle-setting">
                  <span>
                    {t('Reduce motion')}
                    <small>{t('Use a still frame and keep reminders active.')}</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={state.settings.reducedMotion}
                    onChange={(event) => {
                      void host
                        .act('save_settings', {
                          settings: { ...state.settings, reducedMotion: event.target.checked },
                          apiKey: null,
                        })
                        .catch(() => {});
                    }}
                  />
                </label>
              </section>
            </>
          )}
          {tab === 'settings' && (
            <SettingsPage host={host} onSaved={() => setToast(t('Settings saved'))} />
          )}
        </main>
        {panel && (
          <nav className="panel-navigation">
            {navigation
              .filter((item) => item.id !== 'overview')
              .map((item) => (
                <button
                  key={item.id}
                  aria-label={t(item.label)}
                  className={tab === item.id ? 'active' : ''}
                  onClick={() => setTab(item.id)}
                >
                  <item.icon size={17} />
                  <span>{t(item.label)}</span>
                </button>
              ))}
          </nav>
        )}
      </div>
      {reminderOpen && (
        <ReminderDialog
          host={host}
          onClose={() => setReminderOpen(false)}
          onSaved={() => {
            setReminderOpen(false);
            setToast(t('Reminder saved'));
          }}
        />
      )}
      {previewFile && (
        <FilePreview host={host} asset={previewFile} onClose={() => setPreviewFile(undefined)} />
      )}
      {toast && (
        <div className="success-toast" role="status">
          <Check size={17} />
          {toast}
        </div>
      )}
    </div>
  );
}

function Chat({
  host,
  draft,
  setDraft,
  openSettings,
  busy,
  selectedFiles,
  clearFiles,
  chooseFiles,
  importing,
  onPreview,
}: {
  host: Host;
  draft: string;
  setDraft: (value: string) => void;
  openSettings: () => void;
  busy: boolean;
  selectedFiles: string[];
  clearFiles: () => void;
  chooseFiles: () => void;
  importing: boolean;
  onPreview: (asset: Asset) => void;
}) {
  const { t } = useTranslation();
  const state = host.state!;
  const session = state.sessions.find((item) => item.id === state.activeSessionId);
  const end = useRef<HTMLDivElement>(null);
  const [sending, setSending] = useState(false);
  const request = useRef<{ text: string; session: string; id: string } | undefined>(undefined);
  const configured = state.settings.provider.hasApiKey;
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end', behavior: 'instant' });
  }, [session?.messages.at(-1)?.text, session?.messages.length]);
  const send = async () => {
    if (!draft.trim() || busy || sending) return;
    if (!configured) {
      openSettings();
      return;
    }
    const text = draft;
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
        attachmentIds: selectedFiles,
      });
      setDraft('');
      clearFiles();
      request.current = undefined;
    } catch {
      /* Keep the user's unsent draft. */
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="chat-layout">
      <ApprovalCards host={host} />
      <div className="chat-heading">
        <div>
          <h2>{session?.title || t('Conversations')}</h2>
          <span>
            {state.settings.provider.model} <span className="separator">·</span>{' '}
            {t('Only one task runs at a time.')}
          </span>
        </div>
        <span className="chat-lock">
          <ShieldCheck size={15} />
        </span>
      </div>
      <div className="message-list" aria-live="polite">
        {!session?.messages.length && (
          <div className="chat-welcome">
            <div className="welcome-bear">
              <PetCanvas size={88} still={state.settings.reducedMotion} />
            </div>
            <h1>{t('A place to think together.')}</h1>
            <p>{t('Send a thought, a question, or something you want to remember.')}</p>
            {!configured && (
              <button className="button" onClick={openSettings}>
                <Settings2 size={15} />
                {t('Configure model')}
              </button>
            )}
          </div>
        )}
        {session?.messages
          .filter((message) => message.text || message.status === 'streaming')
          .map((message) => (
            <article
              key={message.id}
              className={`message message-${message.role} ${message.status === 'failed' ? 'message-error' : ''}`}
            >
              <span className="message-avatar">
                {message.role === 'assistant' ? (
                  <img src="/brand.svg" alt="" />
                ) : message.role === 'tool' ? (
                  <Command size={15} />
                ) : (
                  <span>{t('You')}</span>
                )}
              </span>
              <div className="message-content">
                <div className="message-author">
                  {t(
                    message.role === 'assistant'
                      ? 'White Bear'
                      : message.role === 'tool'
                        ? 'Local tool'
                        : 'You',
                  )}
                </div>
                <div className="message-text">
                  {message.role === 'tool' ? (
                    <details className="tool-details">
                      <summary>{t('Local tool')}</summary>
                      <pre>{message.text}</pre>
                    </details>
                  ) : (
                    message.text || <span className="thinking-dots">•••</span>
                  )}
                </div>
              </div>
            </article>
          ))}
        <div ref={end} />
      </div>
      {state.run?.sessionId === state.activeSessionId && state.run.error && (
        <div className="run-error" role="alert">
          {state.run.error}
        </div>
      )}
      <div className="composer-area">
        {!!selectedFiles.length && (
          <div className="selected-files">
            {selectedFiles.map((id) => {
              const file = state.assets.find((file) => file.id === id);
              return file ? (
                <button type="button" key={id} onClick={() => onPreview(file)}>
                  <Files size={13} />
                  {file.name}
                </button>
              ) : null;
            })}
            <button type="button" onClick={clearFiles} aria-label={t('Remove selected files')}>
              <X size={13} />
            </button>
          </div>
        )}
        <FileCards
          host={host}
          assets={state.assets
            .filter((file) => file.sessionId === state.activeSessionId && file.kind === 'artifact')
            .slice(0, 3)}
          onPreview={onPreview}
        />
        {busy && (
          <div className="run-status">
            <LoaderCircle size={13} className="spin" />
            {t(
              state.approvals.length
                ? 'Waiting for your permission…'
                : host.activity === 'working'
                  ? 'Using a local tool…'
                  : 'Thinking…',
            )}
            <button
              className="text-button"
              onClick={() => {
                void host.act('cancel_run').catch(() => {});
              }}
            >
              <Square size={11} />
              {t('Stop task')}
            </button>
          </div>
        )}
        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <textarea
            aria-label={t('Message Bear…')}
            placeholder={t('Message Bear…')}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            rows={2}
            maxLength={16000}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <div className="composer-bottom">
            <span>
              <button
                type="button"
                className="icon-button"
                disabled={!native || importing}
                aria-label={t('Add files')}
                title={t('Add files')}
                onClick={chooseFiles}
              >
                {importing ? <LoaderCircle size={15} className="spin" /> : <Paperclip size={16} />}
              </button>
              <ShieldCheck size={13} />
              {t(configured ? 'Saved locally' : 'Model not configured')}
            </span>
            <button
              className="send-button"
              aria-label={t('Send')}
              type="submit"
              disabled={!draft.trim() || busy || sending}
            >
              {sending ? <LoaderCircle size={17} className="spin" /> : <ArrowUp size={18} />}
            </button>
          </div>
        </form>
        <p className="composer-hint">{t('Enter to send · Shift+Enter for a new line')}</p>
      </div>
    </div>
  );
}

function ReminderRows({
  reminders,
  host,
  compact = false,
}: {
  reminders: Reminder[];
  host: Host;
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const labels = {
    pending: 'Upcoming',
    due: 'Due now',
    completed: 'Completed',
    cancelled: 'Cancelled',
  };
  return (
    <div className={`reminder-list ${compact ? 'compact-reminders' : ''}`}>
      {reminders.map((reminder) => (
        <div className={`reminder-row ${reminder.status}`} key={reminder.id}>
          <span className="reminder-symbol">
            {reminder.status === 'completed' ? <Check size={17} /> : <Bell size={17} />}
          </span>
          <div className="reminder-info">
            <strong>{reminder.title}</strong>
            <span>
              {formatDate(reminder.dueAt, i18n.language)}
              <span className="reminder-status">{t(labels[reminder.status])}</span>
            </span>
          </div>
          {(reminder.status === 'pending' || reminder.status === 'due') && (
            <div className="reminder-actions">
              <IconButton
                label={t('Complete')}
                onClick={() => {
                  void host
                    .act('update_reminder', {
                      id: reminder.id,
                      revision: reminder.revision,
                      action: 'complete',
                    })
                    .catch(() => {});
                }}
              >
                <Check size={16} />
              </IconButton>
              {!compact && (
                <>
                  <IconButton
                    label={t('Snooze 10 min')}
                    onClick={() => {
                      void host
                        .act('update_reminder', {
                          id: reminder.id,
                          revision: reminder.revision,
                          action: 'snooze',
                        })
                        .catch(() => {});
                    }}
                  >
                    <Clock3 size={16} />
                  </IconButton>
                  <IconButton
                    label={t('Cancel reminder')}
                    onClick={() => {
                      void host
                        .act('update_reminder', {
                          id: reminder.id,
                          revision: reminder.revision,
                          action: 'cancel',
                        })
                        .catch(() => {});
                    }}
                  >
                    <X size={15} />
                  </IconButton>
                </>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function localInputDate(timestamp: number): string {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function ReminderDialog({
  host,
  onClose,
  onSaved,
}: {
  host: Host;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [title, setTitle] = useState('');
  const [time, setTime] = useState(localInputDate(Date.now() + 60000));
  const [saving, setSaving] = useState(false);
  const id = useRef(crypto.randomUUID());
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [onClose]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await host.act('create_reminder', {
        title,
        dueAt: new Date(time).getTime(),
        operationId: id.current,
      });
      onSaved();
    } catch {
      /* Host displays validation errors without closing this form. */
    } finally {
      setSaving(false);
    }
  };
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="reminder-title">
        <div className="modal-heading">
          <span className="modal-icon">
            <Bell size={21} />
          </span>
          <IconButton label={t('Close')} onClick={onClose}>
            <X size={18} />
          </IconButton>
        </div>
        <h2 id="reminder-title">{t('What should I remind you about?')}</h2>
        <p>{t('Runs without AI')}</p>
        <form onSubmit={(event) => void submit(event)}>
          <label className="field">
            {t('Reminder title')}
            <input
              autoFocus
              required
              maxLength={200}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t('For example, check the report')}
            />
          </label>
          <label className="field">
            {t('When')}
            <input
              type="datetime-local"
              required
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          </label>
          <div className="time-presets">
            {[1, 10].map((minutes) => (
              <button
                type="button"
                key={minutes}
                onClick={() => setTime(localInputDate(Date.now() + minutes * 60000))}
              >
                {t(minutes === 1 ? 'In 1 minute' : 'In 10 minutes')}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                const date = new Date();
                date.setDate(date.getDate() + 1);
                date.setHours(9, 0, 0, 0);
                setTime(localInputDate(date.getTime()));
              }}
            >
              {t('Tomorrow at 09:00')}
            </button>
          </div>
          <div className="time-confirmation">
            <Clock3 size={14} />
            {time && Number.isFinite(new Date(time).getTime())
              ? formatDate(new Date(time).getTime(), i18n.language, true)
              : '—'}
          </div>
          <div className="modal-actions">
            <button type="button" className="button" onClick={onClose}>
              {t('Cancel')}
            </button>
            <button className="button primary" type="submit" disabled={saving || !title.trim()}>
              {saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}
              {t(saving ? 'Saving…' : 'Save reminder')}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function SettingsPage({ host, onSaved }: { host: Host; onSaved: () => void }) {
  const { t } = useTranslation();
  const state = host.state!;
  const [settings, setSettings] = useState<Settings>(state.settings);
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connection, setConnection] = useState('');
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setConnection('');
    try {
      await host.act('save_settings', { settings, apiKey: key || null });
      setKey('');
      onSaved();
    } catch {
      /* Keep unsaved configuration visible. */
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">YOUR SPACE, YOUR WAY</div>
          <h1>{t('Make yourself at home.')}</h1>
        </div>
      </div>
      <form onSubmit={(event) => void save(event)} className="settings-form">
        <section className="card settings-card">
          <div className="settings-section-title">
            <span className="setting-icon">
              <Command size={19} />
            </span>
            <div>
              <h2>{t('Model service')}</h2>
              <p>{t('OpenAI-compatible endpoint, including New API.')}</p>
            </div>
          </div>
          <div className="settings-fields">
            <label className="field">
              {t('Base URL')}
              <input
                type="url"
                required
                value={settings.provider.baseUrl}
                onChange={(event) =>
                  setSettings({
                    ...settings,
                    provider: { ...settings.provider, baseUrl: event.target.value },
                  })
                }
              />
            </label>
            <label className="field">
              {t('Model ID')}
              <input
                required
                value={settings.provider.model}
                onChange={(event) =>
                  setSettings({
                    ...settings,
                    provider: { ...settings.provider, model: event.target.value },
                  })
                }
              />
            </label>
            <label className="field">
              {t('API key')}
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                disabled={!native}
                value={key}
                onChange={(event) => setKey(event.target.value)}
                placeholder={t(
                  state.settings.provider.hasApiKey
                    ? 'Key saved · leave blank to keep it'
                    : 'Enter your API key',
                )}
              />
              <small>
                <ShieldCheck size={12} />
                {t('Stored in your operating system credential store.')}
              </small>
            </label>
            <div className="connection-row">
              <button
                className="button small"
                type="button"
                disabled={!native || testing || !state.settings.provider.hasApiKey}
                onClick={() => {
                  setTesting(true);
                  setConnection('');
                  void host
                    .act<{ selectedModelListed: boolean }>('test_connection')
                    .then((result) =>
                      setConnection(
                        t(
                          result?.selectedModelListed
                            ? 'Connected. Selected model is listed.'
                            : 'Connected, but the selected model is not listed.',
                        ),
                      ),
                    )
                    .catch(() => {})
                    .finally(() => setTesting(false));
                }}
              >
                {testing ? <LoaderCircle size={14} className="spin" /> : <ShieldCheck size={14} />}
                {t(testing ? 'Connecting…' : 'Test connection')}
              </button>
              <small>
                {connection || t('Checks the model list without generating a response.')}
              </small>
            </div>
          </div>
        </section>
        <section className="card language-card">
          <label>
            <span>{t('Language')}</span>
            <select
              aria-label={t('Language')}
              value={settings.language}
              onChange={(event) =>
                setSettings({ ...settings, language: event.target.value as 'zh' | 'en' })
              }
            >
              <option value="zh">简体中文</option>
              <option value="en">English</option>
            </select>
          </label>
        </section>
        <section className="card settings-card capability-settings">
          <div className="settings-section-title">
            <span className="setting-icon">
              <Files size={18} />
            </span>
            <div>
              <h2>{t('Built-in tools, ready when needed.')}</h2>
              <p>{t('Capabilities load on demand; access stays under your control.')}</p>
            </div>
          </div>
          {(
            [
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
            ] as const
          ).map((item) => (
            <label className="capability-toggle" key={item.id}>
              <span>
                <strong>{t(item.label)}</strong>
                <small>{t(item.detail)}</small>
              </span>
              <input
                type="checkbox"
                checked={settings.capabilities[item.id]}
                onChange={(event) =>
                  setSettings({
                    ...settings,
                    capabilities: { ...settings.capabilities, [item.id]: event.target.checked },
                  })
                }
              />
            </label>
          ))}
        </section>
        <div className="settings-save">
          <button className="button primary" disabled={saving} type="submit">
            {saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}
            {t(saving ? 'Saving…' : 'Save settings')}
          </button>
        </div>
      </form>
      <section className="card settings-card desktop-controls">
        <div className="settings-section-title">
          <span className="setting-icon">
            <Settings2 size={18} />
          </span>
          <div>
            <h2>{t('Desktop controls')}</h2>
            <p>{t('Local reminders keep running when the AI runtime stops.')}</p>
          </div>
        </div>
        <div className="desktop-buttons">
          <button
            className="button small"
            disabled={!native}
            onClick={() => {
              void host.act('set_pet_visible', { visible: true }).catch(() => {});
            }}
          >
            {t('Show on desktop')}
          </button>
          <button
            className="button small"
            disabled={!native}
            onClick={() => {
              void host.act('set_pet_visible', { visible: false }).catch(() => {});
            }}
          >
            {t('Hide pet')}
          </button>
          <button
            className="button small"
            disabled={!native}
            title={t('Restore interaction from the tray menu.')}
            onClick={() => {
              void host.act('set_pet_passthrough', { enabled: true }).catch(() => {});
            }}
          >
            {t('Enable click-through')}
          </button>
          <button
            className="button small"
            disabled={state.runtime.state === 'stopped' || state.runtime.state === 'busy'}
            onClick={() => {
              void host.act('stop_runtime').catch(() => {});
            }}
          >
            <Power size={13} />
            {t('Stop AI runtime')}
          </button>
        </div>
        <button
          className="text-button danger"
          disabled={!native}
          onClick={() => {
            void host.act('quit_app').catch(() => {});
          }}
        >
          {t('Quit application')}
        </button>
      </section>
    </>
  );
}

function Pet({ host }: { host: Host }) {
  const { t } = useTranslation();
  const [menu, setMenu] = useState(false);
  const down = useRef({ x: 0, y: 0 });
  const dragged = useRef(false);
  const state = host.state!;
  const due = state.reminders.find((reminder) => reminder.status === 'due');
  const busy = state.run?.status === 'running' || state.run?.status === 'starting';
  const size = Math.min(state.settings.petSize, 170);
  return (
    <div className="pet-window">
      <div className="pet-bubble-area">
        {due ? (
          <div className="pet-bubble reminder-bubble" role="status">
            <span>
              <Bell size={13} />
              {t('Time to take a look')}
            </span>
            <strong>{due.title}</strong>
            <div>
              <button
                onClick={() => {
                  void host
                    .act('update_reminder', {
                      id: due.id,
                      revision: due.revision,
                      action: 'complete',
                    })
                    .catch(() => {});
                }}
              >
                <Check size={12} />
                {t('Complete')}
              </button>
              <button
                onClick={() => {
                  void host
                    .act('update_reminder', {
                      id: due.id,
                      revision: due.revision,
                      action: 'snooze',
                    })
                    .catch(() => {});
                }}
              >
                {t('Snooze 10 min')}
              </button>
            </div>
          </div>
        ) : busy ? (
          <div className="pet-status">
            <LoaderCircle size={12} className="spin" />
            {t(host.activity === 'working' ? 'Using a local tool…' : 'Thinking…')}
          </div>
        ) : null}
      </div>
      <button
        className="pet-character"
        aria-label={t('Open chat')}
        onPointerDown={(event) => {
          down.current = { x: event.clientX, y: event.clientY };
          dragged.current = false;
        }}
        onPointerMove={(event) => {
          if (
            native &&
            event.buttons === 1 &&
            !dragged.current &&
            Math.hypot(event.clientX - down.current.x, event.clientY - down.current.y) > 5
          ) {
            dragged.current = true;
            void getCurrentWindow()
              .startDragging()
              .catch((error) => host.setError(String(error)));
          }
        }}
        onClick={() => {
          if (!dragged.current) {
            void host.act('open_window', { kind: 'panel' }).catch(() => {});
          }
        }}
      >
        <PetCanvas size={size} still={state.settings.reducedMotion} />
      </button>
      <div className="pet-toolbar">
        <IconButton
          label={t('Open chat')}
          onClick={() => {
            void host.act('open_window', { kind: 'panel' }).catch(() => {});
          }}
        >
          <MessageCircle size={17} />
        </IconButton>
        <span />
        <IconButton
          label={t('Open workbench')}
          onClick={() => {
            void host.act('open_web_workbench').catch(() => {});
          }}
        >
          <Expand size={16} />
        </IconButton>
        <span />
        <IconButton label={t('Settings')} onClick={() => setMenu(!menu)}>
          <Ellipsis size={18} />
        </IconButton>
      </div>
      {menu && (
        <div className="pet-menu">
          <button
            onClick={() => {
              setMenu(false);
              void host.act('set_pet_visible', { visible: false }).catch(() => {});
            }}
          >
            <Minus size={14} />
            {t('Hide pet')}
          </button>
          <button
            onClick={() => {
              setMenu(false);
              void host.act('set_pet_passthrough', { enabled: true }).catch(() => {});
            }}
          >
            <ArrowDown size={14} />
            {t('Enable click-through')}
          </button>
          <button
            onClick={() => {
              setMenu(false);
              void host.act('quit_app').catch(() => {});
            }}
          >
            <Power size={14} />
            {t('Quit application')}
          </button>
        </div>
      )}
    </div>
  );
}
