import { deskFormat, type OfficeLink, type OfficeSource } from '../../../packages/contracts/src/office';
import { CanvasWorkspacePanel } from './components/canvas-workspace';
import { AutomationsPanel } from './components/automations-panel';
import './components/canvas-workspace.css';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bell,
  Check,
  CheckCheck,
  CircleHelp,
  CodeXml,
  FileText,
  ImagePlus,
  Clock3,
  Coffee,
  Command,
  Ellipsis,
  Expand,
  Home,
  LoaderCircle,
  MessageCircle,
  Minus,
  Moon,
  Palette,
  Plus,
  Puzzle,
  Power,
  Settings2,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
  Files,
  UserRound,
  Paperclip,
  FolderCode,
  FolderOpen,
  PanelLeft,
} from 'lucide-react';
import type { Reminder, Asset, ProviderSettings, ModelConfiguration, Workspace } from '@dlow-pet/contracts';
import { FileCards, FilePreview, ApprovalCards } from './components/product-panels';
import { PetCanvas } from './components/pet-canvas';
import { command, native, webWorkbench } from './host';
import { WorkspacePanel } from './components/workspace-panel';
import { SettingsWorkspace } from './components/settings-workspace';
import type { SettingsCategory } from './components/settings-page';
import { ContextIndicator } from './components/context-indicator';
import { skillUnavailable } from './components/skills-panel';
import { ToolProgress } from './components/tool-progress';
import { ConversationMessages } from './components/conversation-messages';
import { ComposerOptions } from './components/composer-options';
import { ComposerAttachments } from './components/composer-attachments';
import { WorkspaceNavigation, ConversationWorkspace } from './components/workspace-navigation';
import { ModelControl } from './components/model-control';
import { ReasoningControl } from './components/reasoning-control';
import { AccessModeControl } from './components/access-mode-control';
import { getModelProviders, reasoningLevels, selectProviderModel, providerService, providerGroupName } from './model-providers';
import {
  ChatInput,
  useI18n,
  useTheme,
  type ChatInputHandle,
} from 'pi-web/components';
import { useHost, type Host } from './use-host';
import brandLogoUrl from './assets/brand.png';
import { ExtensionDialogs, ExtensionWidgets, ExtensionStatusBar, ExtensionToasts } from './components/extension-ui';
import './components/preferences.css';
import './components/sidebar-layout.css';
import { EmbeddedBrowserPanel } from './components/embedded-browser-panel';
import { TemporaryChatPanel } from './components/temporary-chat-panel';
import { ResizableSidePanel } from './components/resizable-side-panel';
import { MarketplacePanel } from './components/marketplace-panel';
import { UpdateBadge } from './components/update-panel';
import { NewSideTab, SidePanelLauncher, sidePanelTools, type SidePanelKind } from './components/side-panel-launcher';
import './components/side-panel.css';
import { SidebarTools, ConversationResources } from './components/sidebar-tools';
import { ThemeToggle } from './components/theme-toggle';

type Tab =
  'overview' | 'chat' | 'workspace' | 'files' | 'canvas' | 'marketplace' | 'account' | 'reminders' | 'appearance' | 'settings';
const navigation = [
  { id: 'overview', label: 'Overview', icon: Home },
  { id: 'chat', label: 'Conversations', icon: MessageCircle },
  { id: 'workspace', label: 'Workspace', icon: FolderCode },
  { id: 'files', label: 'Files', icon: Files },
  { id: 'canvas', label: 'Create', icon: Sparkles },
  { id: 'marketplace', label: 'Plugins', icon: Puzzle },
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
        {host.error || 'Waven'}
      </div>
    );
  return (
    <>
      {view === 'pet' ? <Pet host={host} /> : <Workbench host={host} panel={view === 'panel'} />}
      {view !== 'pet' && (
        <>
          <ExtensionDialogs host={host} />
          <ExtensionToasts host={host} />
        </>
      )}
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

// Match sidebar-layout.css without re-rendering the transcript for every pixel of a resize.
function useSidebarOverlay(hasSidePanel: boolean) {
  const media = useMemo(
    () => window.matchMedia(hasSidePanel ? '(max-width: 1279px)' : '(max-width: 760px)'),
    [hasSidePanel],
  );
  const subscribe = useCallback((notify: () => void) => {
    media.addEventListener('change', notify);
    return () => media.removeEventListener('change', notify);
  }, [media]);
  return useSyncExternalStore(subscribe, () => media.matches);
}

function Workbench({ host, panel }: { host: Host; panel: boolean }) {
  const { t } = useTranslation();
  const { setLocale } = useI18n();
  const { isDark: isDarkTheme, setThemePreference } = useTheme();
  const state = host.state!;
  useEffect(() => {
    setLocale(state.settings.language === 'zh' ? 'zh-CN' : 'en');
  }, [state.settings.language, setLocale]);
  useEffect(() => {
    document.documentElement.dataset.reducedMotion = String(state.settings.reducedMotion);
  }, [state.settings.reducedMotion]);
  const [tab, setTab] = useState<Tab>('chat');
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory | null>(null);
  const [sidePanel,setSidePanel] = useState<SidePanelKind | null>(null);
  const overlay = useSidebarOverlay(!!sidePanel);
  const [drawerOpen, setSidebarOpen] = useState(false);
  const sidebarOpen = overlay && drawerOpen;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const sidebarVisible = overlay ? sidebarOpen : !sidebarCollapsed;
  const revealSidebar = useCallback(() => {
    if (overlay) setSidebarOpen(true);
    else setSidebarCollapsed(false);
  }, [overlay]);
  useEffect(() => {
    if (!overlay) setSidebarOpen(false);
  }, [overlay]);
  const sidebarElement = useRef<HTMLElement>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!sidebarOpen) return;
    const sidebar = sidebarElement.current;
    const search = sidebar?.querySelector<HTMLElement>('input[type="search"]');
    (search ?? sidebar?.querySelector<HTMLElement>('.new-chat'))?.focus();
    const keyboard = (event: KeyboardEvent) => {
      // Portalled dialogs own their own focus and Escape handling.
      if (document.querySelector('[role="dialog"]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        setSidebarOpen(false);
      }
      if (event.key !== 'Tab') return;
      const controls = Array.from(
        sidebarElement.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href]') ??
          [],
      ).filter((element) => element.getClientRects().length);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => {
      window.removeEventListener('keydown', keyboard);
      // Docking an open drawer keeps its search field visible and focused.
      if (sidebar && !sidebar.getClientRects().length &&
          (sidebar.contains(document.activeElement) || document.activeElement === document.body)) {
        sidebarToggle.current?.focus();
      }
    };
  }, [sidebarOpen]);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [reminderTab, setReminderTab] = useState<'reminders' | 'automations'>('reminders');
  const [sidePanelTabs, setSidePanelTabs] = useState<SidePanelKind[]>([]);
  const [browserRevision, setBrowserRevision] = useState(0);
  const currentSession = state.sessions.find((session) => session.id === state.activeSessionId);
  const [terminalStarted,setTerminalStarted] = useState(false);
  const [sideChatSession,setSideChatSession] = useState<{id:string;title:string}>();
  const openSidePanel = useCallback((kind: SidePanelKind) => {
    setSidePanelTabs(tabs => {
      if (kind === 'start') return tabs.includes('start') ? tabs : [...tabs, 'start'];
      if (tabs.includes(kind)) return tabs.filter(tab => tab !== 'start');
      return tabs.includes('start') ? tabs.map(tab => tab === 'start' ? kind : tab) : [...tabs, kind];
    });
    setSidePanel(kind);if(kind==='terminal')setTerminalStarted(true);
    if (kind === 'chat') {
      setSideChatSession(previous => previous ?? { id: state.activeSessionId, title: currentSession?.title ?? '' });
    }
  }, [state.activeSessionId, currentSession?.title]);
  const browserOpened = useCallback(() => {
    setBrowserRevision(value => value + 1);
    openSidePanel('browser');
  }, [openSidePanel]);
  const selectSideTab = (kind: SidePanelKind, focus = false) => {
    setSidePanel(kind);
    if (focus) requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-side-tab="${kind}"]`)?.focus());
  };
  const closeSideTab = (kind: SidePanelKind) => {
    const index = sidePanelTabs.indexOf(kind);
    const remaining = sidePanelTabs.filter(tab => tab !== kind);
    const next = sidePanel === kind ? remaining[Math.min(index, remaining.length - 1)] ?? null : sidePanel;
    setSidePanelTabs(remaining);
    setSidePanel(next);
    if (kind === 'terminal') setTerminalStarted(false);
    if (kind === 'chat') setSideChatSession(undefined);
    requestAnimationFrame(() => {
      if (next) document.querySelector<HTMLButtonElement>(`[data-side-tab="${next}"]`)?.focus();
      else document.querySelector<HTMLButtonElement>('.side-panel-launcher')?.focus();
    });
  };
  const [prompt, setPrompt] = useState<{ id: string; text: string; sessionId: string; merge?: boolean }>();
  const [toast, setToast] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [layoutOnly, setLayoutOnly] = useState<string[]>([]);
  const toggleLayout = useCallback((id: string) => {
    setLayoutOnly(items => items.includes(id) ? items.filter(item => item !== id) : [...items, id]);
  }, []);
  const [previewFile, setPreviewFile] = useState<Asset>();
  const [office, setOffice] = useState<{
    sessionId: string;
    workspace?: Workspace | null;
    source: OfficeSource;
    link?: OfficeLink;
  }>();
  const openOffice = (source: OfficeSource) =>
    setOffice({ sessionId: state.activeSessionId, workspace: currentSession?.workspace, source });
  const openFile = (asset: Asset) => {
    if (native && state.settings.capabilities.office && deskFormat(asset.name))
      openOffice({ assetId: asset.id });
    else setPreviewFile(asset);
  };
  useEffect(() => { setPreviewFile(undefined); }, [state.activeSessionId]);
  const [importing, setImporting] = useState(false);
  const navigate = (next: Tab) => {
    const category =
      next === 'settings'
        ? 'general'
        : next === 'appearance'
          ? 'appearance'
          : next === 'account'
            ? 'account'
            : null;
    setSidebarOpen(false);
    if (category) setSettingsCategory(category);
    else {
      setTab(next);
      setSettingsCategory(null);
    }
  };
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === ',') {
        event.preventDefault();
        if (event.repeat || event.isComposing || document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"], .modal-backdrop',
        )) return;
        setSettingsCategory((current) => (current ? null : 'general'));
        setSidebarOpen(false);
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);
  const activeSession = useRef(state.activeSessionId);
  activeSession.current = state.activeSessionId;
  const activeWorkspace = useRef(currentSession?.workspace?.id);
  activeWorkspace.current = currentSession?.workspace?.id;
  useEffect(() => setSelectedFiles([]), [state.activeSessionId]);
  // A message can outlive the 200 entries in the recent file list. Resolve the
  // reference on click, never read all historical attachments on each refresh.
  const [recalled, setRecalled] = useState<Asset[]>([]);
  const pendingLink = useRef(false);
  const selection = useRef(selectedFiles);
  selection.current = selectedFiles;
  useEffect(() => {
    setLayoutOnly((items) =>
      items.some((id) => !selectedFiles.includes(id))
        ? items.filter((id) => selectedFiles.includes(id))
        : items,
    );
    setRecalled((items) =>
      items.some((item) => !selectedFiles.includes(item.id))
        ? items.filter((item) => selectedFiles.includes(item.id))
        : items,
    );
  }, [selectedFiles]);
  const openResult = useCallback(
    async (link: OfficeLink, attach = false, localPicture = false) => {
      if (pendingLink.current) return;
      pendingLink.current = true;
      const sessionId = state.activeSessionId;
      try {
        const result = await command<{ asset?: Asset; workspace?: Workspace | null } | null>(
          'resolve_file_reference',
          { sessionId, source: link.source },
        );
        if (activeSession.current !== sessionId) return;
        if (!result)
          return setToast(
            t(
              'workspaceId' in link.source
                ? 'Switch back to the original project to open this document.'
                : 'This file belongs to another conversation.',
            ),
          );
        const { asset, workspace } = result;
        if (attach && asset) {
          const ids = selection.current;
          if (ids.includes(asset.id)) return setToast(t('Already attached'));
          if (ids.length >= 4)
            return setToast(
              t('Select up to four files, 8 MiB each, then describe what to change.'),
            );
          setRecalled((items) => [...items.filter((item) => item.id !== asset.id), asset]);
          if (localPicture) setLayoutOnly((items) => [...new Set([...items, asset.id])]);
          setSelectedFiles([...ids, asset.id]);
          return;
        }
        if (asset && (!state.settings.capabilities.office || !deskFormat(asset.name)))
          return setPreviewFile(asset);
        if (!state.settings.capabilities.office)
          return setToast(t('Enable Office files in Built-in tools first.'));
        setOffice({ sessionId, workspace, source: link.source, link });
      } catch {
        if (activeSession.current === sessionId) setToast(t('File unavailable'));
      } finally {
        pendingLink.current = false;
      }
    },
    [state.activeSessionId, state.settings.capabilities.office, t],
  );
  const chooseFiles = async (kind?: 'office') => {
    if (importing) return;
    const sessionId = state.activeSessionId;
    setImporting(true);
    try {
      const files = await host.act<Asset[]>('choose_files', { sessionId, kind });
      if (files?.length && activeSession.current === sessionId) {
        if (files.length === 1 && deskFormat(files[0].name)) {
          openFile(files[0]);
          return;
        }
        const ids = [...new Set([...selection.current, ...files.map((file) => file.id)])];
        if (ids.length > 4)
          setToast(t('Up to four files fit in a message. The other files are available in Files.'));
        setSelectedFiles(ids.slice(0, 4));
        navigate('chat');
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
  const chatElement = (<Chat
                host={host}
                prompt={prompt}
                consumePrompt={() => setPrompt(undefined)}
                openSettings={(category = 'general') => setSettingsCategory(category)}
                openWorkspace={() => navigate('workspace')}
                openFiles={() => navigate('files')}
                openDocument={() => void chooseFiles('office')}
                openCanvas={() => navigate('canvas')}
                active={settingsCategory === null}
                busy={busy}
                selectedFiles={selectedFiles}
                layoutOnly={layoutOnly}
                toggleLayout={toggleLayout}
                clearFiles={() => setSelectedFiles([])}
                selectFiles={(sessionId, ids) => {
                  if (activeSession.current === sessionId) setSelectedFiles(ids);
                }}
                importing={importing}
                onPreview={openFile}
                onDocument={native ? openResult : undefined}
                recalled={recalled}
                onBrowserOpened={browserOpened}
              />);
  const startPrompt = (text: string) => {
    setPrompt({ id: crypto.randomUUID(), text: t(text), sessionId: state.activeSessionId });
    navigate('chat');
  };
  return (
    <>
      <div
        hidden={settingsCategory !== null}
        className={`app-shell ${panel ? 'compact-shell' : ''} ${sidebarOpen ? 'session-sidebar-open' : ''} ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${sidePanel ? 'has-side-panel' : ''}`}
      >
        {sidebarOpen && (
          <button
            className="session-sidebar-backdrop"
            aria-label={t('Close sidebar')}
            tabIndex={-1}
            onClick={() => setSidebarOpen(false)}
          />
        )}
        {!panel && (
          <aside inert={!!office} className="sidebar" id="workbench-sidebar" ref={sidebarElement}>
            <div className="activity-rail">
            </div>
            <div className="session-pane">
              <div className="sidebar-brand-header">
                <img className="sidebar-brand-logo" src={brandLogoUrl} alt="" aria-hidden="true" />
                <span className="sidebar-brand-name">Waven</span>
                <span className="sidebar-brand-byline">by DlowAPI</span>
              </div>
              <WorkspaceNavigation
                onReveal={revealSidebar}
                activeView={settingsCategory === null && !reminderOpen && !previewFile && !office}
                shortcuts={<>              <nav className="rail-primary" aria-label={t('Main navigation')}>
                {navigation.filter((item) => item.id === 'chat' || item.id === 'canvas').map((item) => (
                  <button
                    key={item.id}
                    className={`rail-button ${tab === item.id ? 'active' : ''}`}
                    aria-label={t(item.label)}
                    aria-current={tab === item.id ? 'page' : undefined}
                    onClick={() => navigate(item.id)}
                  >
                    <item.icon size={20} strokeWidth={1.7} />
                    <span className="rail-label">{t(item.id === 'chat' ? 'Chat' : item.label)}</span>
                  </button>
                ))}
              </nav>
</>}
                host={host}
                onConversation={() => {
                  setPrompt(undefined);
                  navigate('chat');
                }}
              />
            </div>
            <SidebarTools active={tab} pending={pending.length} onNavigate={navigate} host={host} dark={isDarkTheme} onThemeChange={() => setThemePreference(isDarkTheme ? 'light' : 'dark')} />
          </aside>
        )}
        <div inert={!!office} className="workspace">
          {!native && !webWorkbench && (
            <div className="preview-banner">
              <CircleHelp size={14} />
              {t('Browser preview · AI and native desktop controls require the desktop app.')}
            </div>
          )}
          <header className="topbar" aria-label={t('Window toolbar')}>
            <div className="toolbar-leading">
              {!panel && (
                <button
                  ref={sidebarToggle}
                  className="icon-button sidebar-mobile-toggle"
                  aria-label={t(sidebarVisible ? 'Hide navigation' : 'Open sidebar')}
                  aria-expanded={sidebarVisible}
                  aria-controls="workbench-sidebar"
                  onClick={() => {
                    if (overlay) setSidebarOpen(value => !value);
                    else setSidebarCollapsed(value => !value);
                  }}
                >
                  <PanelLeft size={18} />
                </button>
              )}
              {!panel && <UpdateBadge busy={busy} />}
              {panel ? (
                <>
                  <img className="tiny-brand" src="/brand.png" alt="Waven" />
                  <strong>Waven</strong>
                </>
              ) : tab === 'chat' ? (
                <>

                  <strong className="toolbar-title" title={currentSession?.title}>{currentSession?.title || t('New conversation')}</strong>
                </>
              ) : (
                <strong className="toolbar-title">{t(navigation.find(item => item.id === tab)!.label)}</strong>
              )}
            </div>
            {!panel && <ConversationResources active={tab} onNavigate={navigate} hasWorkspace={!!currentSession?.workspace} assetCount={state.assets.length} />}
            <div className="topbar-right">
              <ThemeToggle />
              {['starting', 'failed'].includes(state.runtime.state) && <span className={`runtime-pill ${state.runtime.state}`}>
                <span className="status-dot" />{t(runtimeLabels[state.runtime.state])}
              </span>}
              {panel ? (
                <IconButton
                  label={t('Open workbench')}
                  onClick={() => {
                    void host.act('open_window', { kind: 'workbench' }).catch(() => {});
                  }}
                >
                  <Expand size={16} />
                </IconButton>
              ) : null}
              {!panel && <SidePanelLauncher active={!!sidePanel} onNew={() => openSidePanel('start')} />}
            </div>

          </header>
          <div className="workbench-body">
          <main className={`page page-${tab}`}>
            {tab !== 'chat' && <ApprovalCards host={host} />}
            <CanvasWorkspacePanel host={host} visible={tab==='canvas'&&!settingsCategory&&!reminderOpen&&!previewFile && !office} onSignIn={()=>navigate('account')}/>
            {tab === 'overview' && (
              <>
                <div className="page-intro">
                  <div className="eyebrow">
                    <span className="small-line" />
                    {t('LOCAL FIRST · WAVEN')}
                  </div>
                  <h1>
                    {t('From an idea.')}
                    <br />
                    <span>{t('To getting it done.')}</span>
                  </h1>
                  <p>
                    {t(
                      'Ask a question, work on a project, or turn your files into something useful.',
                    )}
                  </p>
                  <div className="intro-actions">
                    <button className="button primary" onClick={() => navigate('chat')}>
                      <MessageCircle size={16} />
                      {t('Start a conversation')}
                      <ArrowRight size={16} />
                    </button>
                    <button className="button" onClick={() => setReminderOpen(true)}>
                      <Plus size={16} />
                      {t('Add reminder')}
                    </button>
                  </div>
                </div>
                <div className="overview-grid">
                  <section className="workspace-intro-card">
                    <div className="card-topline">
                      <span className="eyebrow">Waven <span className="brand-byline">by DlowAPI</span></span>
                      <span className="soft-label">{t('Local workspace')}</span>
                    </div>
                    <img className="overview-brand" src="/brand.png" alt="Waven" />
                    <h2>{t('One workspace for your next step.')}</h2>
                    <p>{t('Conversations, project files and tools, connected in one place.')}</p>
                    <button className="button" onClick={() => navigate('workspace')}>
                      <FolderCode size={16} />
                      {t('Project files')}
                      <ArrowRight size={15} />
                    </button>
                  </section>
                  <div className="overview-side">
                    <section className="card upcoming-card">
                      <div className="section-heading">
                        <h2>
                          <Clock3 size={17} />
                          {t('Up next')}
                        </h2>
                        <button className="text-button" onClick={() => navigate('reminders')}>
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
                          <p>{t('Add a reminder. Get notified when it is time.')}</p>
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
                  <span>{t('Saved locally')}</span>
                </footer>
              </>
            )}
            {tab === 'chat' && chatElement}
            {tab === 'marketplace' && <MarketplacePanel host={host} onUseSkill={name => { setPrompt({ id: crypto.randomUUID(), text: (name.startsWith('/') ? name : `/skill:${name}`) + ' ', sessionId: state.activeSessionId }); navigate('chat'); }} />}
            {tab === 'files' && (
              <>
                <div className="page-heading">
                  <div>
                    <div className="eyebrow">{t('Files and outputs')}</div>
                    <h1>{t('Real files. Ready to use.')}</h1>
                    <p>
                      {t(
                        'Edit Word, Excel and PowerPoint copies and review Word or PDF comments. Originals stay untouched.',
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
                {native && state.settings.capabilities.office && (
                  <div className="office-project-entry">
                    <div>
                      <strong>{t('Thesis project')}</strong>
                      <p>{t('Open a Word document in a project folder to check citations, compare sources and prepare a defense deck.')}</p>
                    </div>
                    <button className="button" onClick={() => navigate('workspace')}>
                      <FolderCode size={16} />{t('Open project files')}
                    </button>
                  </div>
                )}
                <FileCards
                  host={host}
                  assets={state.assets.filter((file) => file.sessionId === state.activeSessionId)}
                  onPreview={openFile}
                />
                {!state.assets.some((file) => file.sessionId === state.activeSessionId) && (
                  <div className="empty-large">
                    <Files size={32} />
                    <h3>{t('Bring a document. Leave with a result.')}</h3>
                    <p>{t('Select up to four files, 8 MiB each, then describe what to change.')}</p>
                  </div>
                )}
                <p className="fine-print">DOCX · XLSX · PPTX · PDF · TXT · MD · CSV · JSON</p>
              </>
            )}
            {tab === 'reminders' && (
              <>
                <nav className="marketplace-tabs" aria-label={t('Reminder sections')}><button className={`button ${reminderTab === 'reminders' ? 'primary' : ''}`} onClick={() => setReminderTab('reminders')}>{t('Reminders')}</button><button className={`button ${reminderTab === 'automations' ? 'primary' : ''}`} onClick={() => setReminderTab('automations')}>{t('Automations')}</button></nav>
                {reminderTab === 'automations' ? <AutomationsPanel host={host} onOpen={id => { void host.act('select_session', { id }).then(() => navigate('chat')); }} /> : <>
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
                      <p>{t('Add a reminder. Get notified when it is time.')}</p>
                    </div>
                  )}
                </section>
                <p className="fine-print">
                  <CircleHelp size={14} />
                  {t('The app must be running. Missed reminders appear when you return.')}
                </p>
                </>}
              </>
            )}
            <div hidden={tab !== 'workspace'}>
              <WorkspacePanel
                visible={tab === 'workspace'}
                key={state.activeSessionId}
                host={host}
                onOffice={(path, workspaceId) =>
                  openOffice({ workspaceId, path })
                }
                onChat={(prompt) => {
                  if (prompt)
                    setPrompt({
                      id: crypto.randomUUID(),
                      text: prompt,
                      sessionId: state.activeSessionId,
                    });
                  navigate('chat');
                }}
              />
            </div>
          </main>
          {sidePanel && <ResizableSidePanel header={<>
              <div className="side-panel-tabs" role="presentation">
              {sidePanelTabs.map(kind => {
                const tool = sidePanelTools.find(tool => tool.kind === kind)!;
                const Icon = tool.icon;
                return <div className="side-panel-tab" data-active={sidePanel===kind} key={kind} role="presentation">
                  <button type="button" role="tab" data-side-tab={kind} aria-selected={sidePanel===kind} tabIndex={sidePanel===kind ? 0 : -1} onClick={()=>selectSideTab(kind)}
                    onKeyDown={event=>{
                      const index = sidePanelTabs.indexOf(kind);
                      const target = event.key==='ArrowRight' ? sidePanelTabs[(index+1)%sidePanelTabs.length]
                        : event.key==='ArrowLeft' ? sidePanelTabs[(index+sidePanelTabs.length-1)%sidePanelTabs.length]
                        : event.key==='Home' ? sidePanelTabs[0] : event.key==='End' ? sidePanelTabs.at(-1) : undefined;
                      if (target) { event.preventDefault(); selectSideTab(target,true); }
                      else if (event.key==='Delete') { event.preventDefault(); closeSideTab(kind); }
                    }}><Icon size={14}/><span>{t(tool.label)}</span></button>
                  <button type="button" className="side-panel-tab-close" title={t('Close {{title}} tab',{title:t(tool.label)})} aria-label={t('Close {{title}} tab',{title:t(tool.label)})} onClick={()=>closeSideTab(kind)}><X size={13}/></button>
                </div>;
              })}
              </div>
              <button className="icon-button" aria-label={t('New side tab')} title={t('New side tab')} onClick={() => openSidePanel('start')}><Plus size={16}/></button>
            </>}>
            {sidePanelTabs.includes('start') && <NewSideTab sessionId={state.activeSessionId} visible={sidePanel==='start'} onTool={openSidePanel} onBrowserOpened={browserOpened}/>}
            <EmbeddedBrowserPanel sessionId={state.activeSessionId} revision={browserRevision} visible={sidePanel==='browser' && !settingsCategory && !reminderOpen && !previewFile && !office} onTool={openSidePanel}/>
            {sideChatSession && <TemporaryChatPanel sessionId={sideChatSession.id} title={sideChatSession.title} visible={sidePanel==='chat'} onBrowserOpened={browserOpened}/>}
            {terminalStarted && (
              <Suspense fallback={<LoaderCircle className="spin" />}>
                <TerminalPanel
                  sessionId={state.activeSessionId}
                  workspaceName={currentSession?.workspace?.name ?? t('Local workspace')}
                  visible={sidePanel === 'terminal'}
                />
              </Suspense>
            )}
          </ResizableSidePanel>}
          </div>
          {panel && (
            <nav className="panel-navigation">
              {navigation
                .filter((item) => item.id !== 'overview')
                .map((item) => (
                  <button
                    key={item.id}
                    aria-label={t(item.label)}
                    title={t(item.label)}
                    className={tab === item.id ? 'active' : ''}
                    onClick={() => navigate(item.id)}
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
        {office && (
          <OfficeStudio
            key={JSON.stringify(office.source)}
            source={office.source}
            link={office.link}
            sessionId={office.sessionId}
            workspace={office.workspace}
            state={state}
            connect={
              !state.settings.provider.hasApiKey || state.settings.provider.enabled === false
                ? () => setSettingsCategory('model')
                : undefined
            }
            attached={selectedFiles}
            onChat={(assets, instruction) => {
              if (office.sessionId !== activeSession.current) throw new Error('Conversation changed');
              if (office.workspace?.id !== activeWorkspace.current) throw new Error('Workspace changed');
              const files = new Set([...selection.current, ...assets.map(item => item.id)]);
              if (files.size > 4) throw new Error('Up to four attachments per message. Remove a file from the chat draft or select fewer crops.');
              setRecalled(items => [...items.filter(item => !assets.some(a => a.id === item.id)), ...assets]);
              setSelectedFiles([...files]);
              setPrompt({
                id: crypto.randomUUID(),
                sessionId: office.sessionId,
                text: [t('Review the attached excerpts.'), instruction].filter(Boolean).join('\n'),
                merge: true,
              });
              setOffice(undefined);
              navigate('chat');
              setToast(t('Added to your draft. Nothing sent.'));
            }}
            close={() => setOffice(undefined)}
            configure={() => setSettingsCategory('model')}
            openDeck={(assetId) => setOffice({ ...office, link: undefined, source: { assetId } })}
          />
        )}
        {previewFile && (
          <FilePreview host={host} asset={previewFile} onClose={() => setPreviewFile(undefined)} />
        )}
      </div>
      {settingsCategory && (
        <SettingsWorkspace
          host={host}
          category={settingsCategory}
          onCategoryChange={setSettingsCategory}
          onClose={() => setSettingsCategory(null)}
          onChat={() => navigate('chat')}
          onSaved={() => setToast(t('Settings saved'))}
          onUseSkill={(name) => {
            setPrompt({
              id: crypto.randomUUID(),
              text: `/skill:${name} `,
              sessionId: state.activeSessionId,
            });
            navigate('chat');
          }}
        />
      )}
      {toast && (
        <div className="success-toast" role="status">
          <Check size={17} />
          {toast}
        </div>
      )}
    </>
  );
}

function Chat({
  host,
  prompt,
  consumePrompt,
  openSettings,
  openWorkspace,
  openFiles,
  openDocument,
  openCanvas,
  active,
  busy,
  selectedFiles,
  layoutOnly,
  toggleLayout,
  clearFiles,
  selectFiles,
  importing,
  onPreview,
  onDocument,
  recalled,
  onBrowserOpened,
}: {
  host: Host;
  prompt?: { id: string; text: string; sessionId: string; merge?: boolean };
  consumePrompt: () => void;
  openSettings: (category?: 'general' | 'model' | 'skills' | 'account' | 'mcp') => void;
  openWorkspace: () => void;
  openFiles: () => void;
  openDocument: () => void;
  openCanvas: () => void;
  active: boolean;
  busy: boolean;
  selectedFiles: string[];
  layoutOnly: string[];
  toggleLayout: (id: string) => void;
  clearFiles: () => void;
  selectFiles: (sessionId: string, ids: string[]) => void;
  importing: boolean;
  onPreview: (asset: Asset) => void;
  onDocument?: (link: OfficeLink, attach?: boolean, layoutOnly?: boolean) => void;
  recalled: Asset[];
  onBrowserOpened: () => void;
}) {
  const { t } = useTranslation();
  const [welcomeMode, setWelcomeMode] = useState<'chat' | 'code' | 'docs'>('chat');
  const state = host.state!;
  const session = state.sessions.find((item) => item.id === state.activeSessionId);
  const selectedAsset = (id: string) => state.assets.find(item => item.id === id) ?? recalled.find(item => item.id === id);
  const otherRun = busy && state.run?.sessionId !== state.activeSessionId;
  const workspace = session?.workspace;
  const [openingLink, setOpeningLink] = useState(false);
  const linkPending = useRef(false);
  const openLink = useCallback(async (href: string, options?: { external: boolean }) => {
    const external = options?.external ?? false;
    if (linkPending.current) return;
    linkPending.current = true;
    setOpeningLink(true);
    try {
      const result = await command<{kind: string}>('open_chat_link', { sessionId: state.activeSessionId, href, external });
      if (result.kind === 'browser') onBrowserOpened();
    } catch (error) {
      window.dispatchEvent(new CustomEvent('app-error', {detail: String(error instanceof Error ? error.message : error)}));
    } finally { linkPending.current = false; setOpeningLink(false); }
  }, [state.activeSessionId, onBrowserOpened]);
  const input = useRef<ChatInputHandle>(null);
  const editMessage = useCallback((text: string) => {
    input.current?.setText(text);
    input.current?.focus();
  }, []);
  const editorSync = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(editorSync.current), []);
  const [commands, setCommands] = useState<import('@dlow-pet/contracts').RuntimeCommandView[]>([]);
  const loadCommands = async () => {
    const result = await command<{ commands: import('@dlow-pet/contracts').RuntimeCommandView[] }>('list_commands');
    setCommands(result?.commands ?? []); return result?.commands ?? [];
  };
  const editorRevision = useRef('');
  useEffect(() => {
    const ui = state.extensionUi;
    const key = `${ui?.sessionId}:${ui?.editor?.revision}`;
    if (ui?.editor && (!ui.sessionId || ui.sessionId === state.activeSessionId) && editorRevision.current !== key) {
      editorRevision.current = key; input.current?.setText(ui.editor.text); input.current?.focus();
    }
  }, [state.extensionUi?.editor?.revision, state.extensionUi?.sessionId, state.activeSessionId]);
  const queueMessage = (method: 'steer' | 'follow_up', message: string) => {
    const sessionId = state.activeSessionId;
    if (selectedFiles.length) { input.current?.restoreSubmission(message, undefined, `dlow-${sessionId}`); host.setError(t('Send queued messages without attachments.')); return; }
    void host.act(method, { sessionId, runId: state.run?.id, message }).catch(() => input.current?.restoreSubmission(message, undefined, `dlow-${sessionId}`));
  };
  const messageList = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const jumpToLatest = useCallback(() => {
    const list = messageList.current;
    if (list) list.scrollTop = list.scrollHeight;
    following.current = true;
    setShowLatest(false);
  }, []);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelSwitching, setModelSwitching] = useState(false);
  const [reasoningSaving, setReasoningSaving] = useState(false);
  const actionPending = useRef(false);
  const [imagePreviews, setImagePreviews] = useState<Record<string, string>>({});
  useEffect(() => {
    setImagePreviews((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([id]) => selectedFiles.includes(id))),
    );
  }, [selectedFiles.join(',')]);
  const currentSession = useRef(state.activeSessionId);
  currentSession.current = state.activeSessionId;
  const draftKey = `dlow-${state.activeSessionId}`;
  const request = useRef<
    { text: string; session: string; attachments: string; id: string } | undefined
  >(undefined);
  const configured = state.settings.provider.hasApiKey && state.settings.provider.enabled !== false;
  const providerProfiles = useMemo(() => getModelProviders(state.settings), [state.settings]);
  const picker = useMemo(() => {
    // Old account setups can leave an empty group next to a working universal
    // connection. Keep it editable in Settings without offering dead duplicates.
    const universalServices = new Set(providerProfiles
      .filter(p => p.enabled && p.hasApiKey && p.accountGroup === '@universal')
      .map(p => providerService(p).id));
    const enabled = providerProfiles.filter(p => p.enabled && (
      p.hasApiKey || p.id === state.settings.provider.providerId ||
      p.service?.source !== 'account' || !universalServices.has(p.service.id)
    ));
    const groupedServices = new Set<string>();
    const seen = new Set<string>();
    for (const p of enabled) {
      const { id } = providerService(p);
      if (seen.has(id)) groupedServices.add(id);
      seen.add(id);
    }
    const providers = enabled.map(p => {
      const service = providerService(p);
      return {
        id: p.id, name: t(service.name), serviceId: service.id, serviceName: t(service.name),
        groupName: p.service && p.accountGroup !== '@universal' ? t(providerGroupName(p)) : undefined,
        universal: p.accountGroup === '@universal',
      };
    });
    const options = enabled.flatMap(p => {
      const service = providerService(p);
      const providerName = p.accountGroup !== '@universal' && groupedServices.has(service.id)
        ? `${t(service.name)} · ${t(providerGroupName(p))}` : t(service.name);
      const configured = p.models.map(m => ({
        modelId: m.id, name: m.name || m.id, vision: m.vision, provider: p.id, providerName,
      }));
      if (p.accountGroup === '@universal' || p.id !== (state.settings.provider.providerId ?? 'legacy') || !models.length)
        return configured;
      const ids = new Set(p.models.map(m => m.id));
      return [...configured, ...Array.from(new Set(models)).filter(id => !ids.has(id)).map(id => ({
        modelId: id, name: id, provider: p.id, providerName,
      }))];
    });
    return { providers, options };
  }, [providerProfiles, state.settings.provider.providerId, models, t]);
  const modelSource = JSON.stringify([
    state.settings.provider.providerId ?? 'legacy',
    state.settings.provider.baseUrl,
    state.settings.provider.api,
    state.settings.provider.keyStorage,
    state.settings.provider.hasApiKey,
  ]);
  const currentModelSource = useRef(modelSource);
  currentModelSource.current = modelSource;
  const modelRequest = useRef(0);
  const usedPrompt = useRef('');
  useEffect(() => {
    if (prompt?.sessionId !== state.activeSessionId || usedPrompt.current === prompt.id) return;
    usedPrompt.current = prompt.id;
    if (prompt.merge) input.current?.restoreSubmission(prompt.text, undefined, `dlow-${prompt.sessionId}`);
    else input.current?.setText(prompt.text);
    consumePrompt();
  }, [prompt?.id, state.activeSessionId]);
  useEffect(() => {
    modelRequest.current++;
    setModels([]);
    setModelLoading(false);
  }, [modelSource]);
  useEffect(() => () => {
    modelRequest.current++;
  }, []);
  const loadFiles = useCallback(
    async (query?: string) => {
      return (
        (await host.act<{ files: string[]; truncated?: boolean }>('workspace_action', {
          sessionId: state.activeSessionId,
          action: 'workspace_index',
          args: { query },
        })) ?? { files: [] }
      );
    },
    [host.act, state.activeSessionId, workspace?.root],
  );
  const updateProvider = async (patch: Partial<ProviderSettings>, reasoningOnly = false) => {
    if (busy || actionPending.current) return false;
    actionPending.current = true;
    if (reasoningOnly) setReasoningSaving(true);
    else setModelSwitching(true);
    try {
      const previous = state.settings.provider;
      if (reasoningOnly && previous.configurationMode === 'smart')
        patch = { ...patch, overrides: { ...previous.overrides, reasoning: patch.reasoning } };
      await host.act('save_settings', {
        settings: { ...state.settings, provider: { ...state.settings.provider, ...patch } },
        apiKey: null,
      });
      return true;
    } catch {
      /* Host displays the error. */
      return false;
    } finally {
      actionPending.current = false;
      setModelSwitching(false);
      setReasoningSaving(false);
    }
  };
  const loadModels = async () => {
    if (modelLoading) return;
    const request = ++modelRequest.current;
    const source = modelSource;
    const isCurrent = () =>
      request === modelRequest.current && source === currentModelSource.current;
    host.setError('');
    setModelLoading(true);
    try {
      const activeProvider = providerProfiles.find(p => p.id === state.settings.provider.providerId);
      if (activeProvider?.accountGroup === '@universal') {
        // The token's generic /models endpoint can include non-chat models.
        await host.act('account_setup_agent');
        return;
      }
      const result = await command<{ models: string[] }>('test_connection');
      if (isCurrent()) setModels(result?.models ?? []);
    } catch (error) {
      if (isCurrent()) host.setError(String(error));
    } finally {
      if (isCurrent()) setModelLoading(false);
    }
  };
  const upload = async (files: File[]) => {
    if (actionPending.current || !files.length) return;
    if (
      files.length + selectedFiles.length > 4 ||
      files.some((file) => file.size > 8 * 1024 * 1024)
    ) {
      host.setError(t('Select up to four files, 8 MiB each, then describe what to change.'));
      return;
    }
    const sessionId = state.activeSessionId;
    const ids = [...selectedFiles];
    actionPending.current = true;
    setUploading(true);
    try {
      for (const file of files) {
        const dataBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error(t('Cannot read the selected file')));
          reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
          reader.readAsDataURL(file);
        });
        const asset = await host.act<Asset>('upload_asset', {
          sessionId,
          name:
            file.type.startsWith('image/') && !/\.(png|jpe?g|webp)$/i.test(file.name)
              ? `pasted-image-${crypto.randomUUID().slice(0, 8)}.${file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/webp' ? 'webp' : 'png'}`
              : file.name,
          dataBase64,
        });
        if (asset) {
          if (file.type.startsWith('image/'))
            setImagePreviews((previous) => ({
              ...previous,
              [asset.id]: `data:${file.type};base64,${dataBase64}`,
            }));
          ids.push(asset.id);
          selectFiles(sessionId, [...ids]);
        }
      }
    } catch (error) {
      host.setError(String(error));
    } finally {
      actionPending.current = false;
      setUploading(false);
    }
  };
  // Keep scroll changes inside the transcript. A streaming reply must not interrupt reading history.
  const pendingScroll = useRef<number | undefined>(undefined);
  useEffect(() => {
    following.current = true;
    setShowLatest(false);
    return () => {
      if (pendingScroll.current !== undefined) cancelAnimationFrame(pendingScroll.current);
      pendingScroll.current = undefined;
    };
  }, [state.activeSessionId]);
  const latest = session?.messages.at(-1);
  useEffect(() => {
    if (!active || !latest) return;
    if (latest.role === 'user') following.current = true;
    if (!following.current || pendingScroll.current !== undefined) return;
    // Coalesce rapid deltas without deferring the scroll until the stream stops.
    pendingScroll.current = requestAnimationFrame(() => {
      pendingScroll.current = undefined;
      if (following.current && messageList.current?.clientHeight) jumpToLatest();
    });
  }, [active, latest?.id, latest?.text, latest?.role, jumpToLatest]);
  const send = async (text: string, submission = true): Promise<boolean> => {
    const editor = input.current;
    const sessionId = state.activeSessionId;
    const restore = () => {
      if (submission) editor?.restoreSubmission(text, undefined, draftKey);
    };
    if (session?.historyUnavailable || (!text.trim() && !selectedFiles.length) || busy || sending || actionPending.current) {
      restore();
      return false;
    }
    if (!configured) {
      restore();
      openSettings('model');
      return false;
    }
    const layoutOnlyIds = selectedFiles.filter((id) => layoutOnly.includes(id));
    const attachmentKey = JSON.stringify([selectedFiles, layoutOnlyIds]);
    if (layoutOnlyIds.length && !state.settings.capabilities.office) {
      restore();
      host.setError(t('Enable Office files to use Layout only.'));
      return false;
    }
    const visionFiles = selectedFiles.filter(
      (id) =>
        !layoutOnlyIds.includes(id) &&
        ['png', 'jpg', 'jpeg', 'webp'].includes(selectedAsset(id)?.extension ?? ''),
    );
    if (visionFiles.length && !state.settings.provider.vision) {
      restore();
      host.setError(
        t(
          state.settings.capabilities.office &&
            visionFiles.every((id) => selectedAsset(id)?.extension !== 'webp')
            ? 'This model cannot view images. Choose “Use in file” to insert PNG or JPEG in Word or PowerPoint.'
            : 'Enable image input for a vision-capable model in Settings before sending images',
        ),
      );
      return false;
    }
    if (
      !request.current ||
      request.current.text !== text ||
      request.current.session !== state.activeSessionId ||
      request.current.attachments !== attachmentKey
    )
      request.current = {
        text,
        session: state.activeSessionId,
        attachments: attachmentKey,
        id: crypto.randomUUID(),
      };
    setSending(true);
    actionPending.current = true;
    try {
      const receipt = await host.act<{ status: string }>('send_message', {
        sessionId,
        message: text.trim() || t('Please review these attachments.'),
        requestId: request.current.id,
        attachmentIds: selectedFiles,
        ...(layoutOnlyIds.length ? { layoutOnlyIds } : {}),
      });
      if (receipt && ['failed', 'interrupted', 'cancelled'].includes(receipt.status)) {
        // A terminal receipt is durable. An explicit resubmit needs a fresh ID.
        // Transport exceptions below retain the ID to deduplicate uncertain sends.
        request.current = undefined;
        restore();
        return false;
      }
      if (currentSession.current === sessionId) clearFiles();
      request.current = undefined;
      return true;
    } catch {
      restore();
      return false;
    } finally {
      actionPending.current = false;
      setSending(false);
    }
  };
  const documentMode = welcomeMode === 'docs' && native && state.settings.capabilities.office;
  const welcomeHeadline =
    welcomeMode === 'code'
      ? 'Let ideas become runnable code.'
      : welcomeMode === 'docs'
        ? documentMode ? 'Edit and review documents' : 'Work with Office files directly, no extra apps needed.'
        : 'What would you like to work on?';
  const welcomeItems =
    welcomeMode === 'code'
      ? [
          { label: 'Review recent changes', detail: 'Find a useful next step', text: 'Check uncommitted Git changes and flag any edge cases.', icon: FolderCode },
          { label: 'Run checks and tests', detail: 'Find a useful next step', text: 'Run typecheck and tests for this workspace and fix failures.', icon: Command },
          { label: 'Refactor a component', detail: 'Think it through together', text: 'Help me refactor a component cleanly and review the diff.', icon: Sparkles },
        ]
      : welcomeMode === 'docs'
        ? [
            { label: 'Review a Word thesis', detail: 'Think it through together', text: 'Review the structure and evidence of my thesis. Flag unsupported claims, preserve numbers and citation labels, and ask before applying changes.', icon: FileText },
            { label: 'Create a presentation', detail: 'Give your thoughts a shape', text: 'Help me turn an outline into an editable PPTX presentation.', icon: Files },
            { label: 'Clean up a spreadsheet', detail: 'Give your thoughts a shape', text: 'Help me inspect an Excel spreadsheet and add a summary sheet.', icon: Files },
          ]
        : [
            { label: 'Explore a project', detail: 'Find a useful next step', text: 'Help me understand this project and suggest a useful next step.', icon: FolderCode },
            { label: 'Draft a document', detail: 'Give your thoughts a shape', text: 'Help me draft a document. Ask me what it is for first.', icon: Files },
            { label: 'Work through an idea', detail: 'Think it through together', text: 'Help me think through an idea, one question at a time.', icon: Sparkles },
          ];
  return (
    <div className={`chat-layout ${!session?.messages.length ? 'is-empty' : ''}`} data-running={busy || sending} data-activity={state.approvals.length ? 'waiting' : host.activity} data-welcome-mode={welcomeMode}>
      <div className="morning-light" aria-hidden="true">
        <div className="canvas-backdrop" />
      </div>
      <ApprovalCards host={host} />
      <ToolProgress host={host} />
      <div className="message-list" aria-live="polite" ref={messageList}
        onScroll={event => {
          const list = event.currentTarget;
          if (!list.clientHeight) return;
          const nearEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
          if (following.current === nearEnd) return;
          following.current = nearEnd;
          setShowLatest(!nearEnd);
        }}>
        {!session?.messages.length && (
          <div className="chat-welcome">
            <h1>{t(welcomeHeadline)}</h1>
            <p>{t('Explore a project, work with documents, or ask a question.')}</p>
            <div className="welcome-mode-dial" role="group" aria-label={t('Work modes')}>
              {(
                [
                  ['chat', 'Chat', MessageCircle],
                  ['code', 'Coding', CodeXml],
                  ['docs', 'Documents', FileText],
                  ['create', 'Create', ImagePlus],
                ] as const
              ).map(([mode, label, Icon]) => (
                <button
                  key={mode}
                  type="button"
                  className={`welcome-mode-tab ${welcomeMode === mode ? 'active' : ''}`}
                  aria-pressed={welcomeMode === mode}
                  onClick={() => {
                    if (mode === 'create') openCanvas();
                    else setWelcomeMode(mode);
                  }}
                >
                  <Icon size={16} aria-hidden="true" />
                  {t(label)}
                </button>
              ))}
            </div>
            {documentMode ? (
              <div className="welcome-document-actions">
                <button type="button" className="button primary" onClick={openDocument}
                  disabled={importing || uploading || sending}
                  title={t('Edit DOCX, XLSX or PPTX copies and review PDF comments')}>
                  {importing ? <LoaderCircle className="spin" size={15} /> : <FileText size={15} />}
                  {t('Open a document')}
                </button>
                <button type="button" className="button" onClick={openWorkspace}>
                  <FolderOpen size={15} />{t('Project files')}
                </button>
              </div>
            ) : !configured && (
              <button className="button welcome-connect-cta" onClick={() => openSettings('account')}>
                <UserRound size={14} strokeWidth={1.65} />
                {t('Sign in and connect models')}
              </button>
            )}
          </div>
        )}
        <ConversationMessages
          messages={session?.messages ?? []}
          sessionId={state.activeSessionId}
          run={state.run}
          live={host.tool}
          act={host.act}
          setError={host.setError}
          cwd={session?.workspace?.root}
          onOpenLink={openLink}
          onEdit={editMessage}
          onDocument={onDocument}
        />
      </div>
      {session?.historyUnavailable && (
        <div className="run-error" role="alert">
          {t('This conversation could not be read. Its file is preserved. You can still open another chat.')}
        </div>
      )}
      {state.run?.sessionId === state.activeSessionId && state.run.error && (
        <div className="run-error" role="alert">
          {state.run.error}
        </div>
      )}
      <div className="composer-area">
        {showLatest && !!latest && (
          <button className="icon-button jump-to-latest" onClick={jumpToLatest}
            aria-label={t('Jump to latest message')} title={t('Jump to latest message')}>
            <ArrowDown size={17} />
          </button>
        )}
        {openingLink && <p role="status" className="fine-print">{t('Opening page…')}</p>}
        <FileCards
          host={host}
          assets={state.assets
            .filter((file) => file.sessionId === state.activeSessionId && file.kind === 'artifact')
            .slice(0, 3)}
          onPreview={onPreview}
        />
        {otherRun && <div className="run-status">{t('A task is running in another conversation.')}</div>}
        {busy && !otherRun && (
          <div className="run-status">
            <svg
              className="wave-loader"
              viewBox="0 0 20 10"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path className="wave-track" d="M1 6 C 4 1, 7 1, 10 5 C 13 9, 16 9, 19 4" />
              <path className="wave-flow" d="M1 6 C 4 1, 7 1, 10 5 C 13 9, 16 9, 19 4" />
            </svg>
            {t(
              state.approvals.length
                ? 'Waiting for your permission…'
                : host.activity === 'working'
                  ? 'Using a local tool…'
                  : 'Thinking…',
            )}

          </div>
        )}
        <fieldset
          className="desktop-composer-controls"
          disabled={session?.historyUnavailable || modelSwitching || reasoningSaving || uploading || importing}
        >
          {!!session?.usedSkills?.length && (
            <div className="skills-used">
              <span>{t('Skills used')}</span>
              {session.usedSkills.map((skill) => (
                <button
                  key={skill.id}
                  type="button"
                  title={skill.hash}
                  onClick={() => openSettings('skills')}
                >
                  {t(skill.name)}
                </button>
              ))}
            </div>
          )}
          <div className="pi-composer-box desktop-composer" onInput={event => {
            if (!(event.target instanceof HTMLTextAreaElement) || !['ready', 'busy'].includes(state.runtime.state)) return;
            const text = event.target.value; clearTimeout(editorSync.current);
            editorSync.current = setTimeout(() => { void command('editor_text', { text }).catch(() => {}); }, 120);
          }}>
            <ExtensionWidgets host={host} placement="aboveEditor" />
            <ComposerAttachments
              host={host}
              assets={selectedFiles.flatMap((id) => {
                const asset = selectedAsset(id);
                return asset ? [asset] : [];
              })}
              previews={imagePreviews}
              layoutOnly={layoutOnly}
              toggleLayout={toggleLayout}
              disabled={uploading || sending}
              onPreview={onPreview}
              onRemove={(id) =>
                selectFiles(
                  state.activeSessionId,
                  selectedFiles.filter((item) => item !== id),
                )
              }
            />
            <ChatInput
              ref={input}
              hostManaged
              hostAttachmentCount={selectedFiles.length}
              hostStatus={<>
                <ContextIndicator usage={session?.contextUsage} provider={state.settings.provider}
                  busy={busy || sending || modelSwitching || uploading || importing} active={active}
                  sessionId={state.activeSessionId} onCompact={() => { void send('/compact', false); }} />
                <ComposerOptions loading={modelLoading} disabled={!configured || busy || sending || modelSwitching}
                  onRefresh={() => void loadModels()} onSettings={() => openSettings('model')} />
              </>}
              ariaLabel={t('Message')}
              placeholder={t('Message Waven…')}
              draftKey={draftKey}
              cwd={workspace?.root ?? null}
              onLoadFileIndex={loadFiles}
              isStreaming={busy && !otherRun}
              onSend={(text) => {
                void send(text);
              }}
              onSteer={text => queueMessage('steer', text)}
              onFollowUp={text => queueMessage('follow_up', text)}
              onAbort={() => {
                if (busy && state.run?.sessionId === state.activeSessionId)
                  void host.act('cancel_run', { runId: state.run.id, sessionId: state.activeSessionId }).catch(() => {});
              }}
              model={{ provider: state.settings.provider.providerId ?? 'legacy', modelId: state.settings.provider.model }}
              hostModelControl={<ModelControl
                providers={picker.providers}
                value={{ provider: state.settings.provider.providerId ?? 'legacy', modelId: state.settings.provider.model }}
                options={picker.options}
                busy={modelSwitching || busy || sending} selectionPending={reasoningSaving} loading={modelLoading}
                refreshDisabled={!configured || busy || sending || modelSwitching}
                onChange={async (providerId, modelId) => {
                  const p = providerProfiles.find(p => p.id === providerId);
                  if (!p) return false;
                  const m = p.models.find(m => m.id === modelId);
                  if (m) return updateProvider(selectProviderModel(p, m));
                  const result = await command<{ model: ModelConfiguration }>('resolve_model_config', { modelId, api: p.api, baseUrl: p.baseUrl, templateId: p.templateId });
                  return updateProvider(selectProviderModel(p, result.model));
                }}
                onRefresh={() => void loadModels()} onSettings={() => openSettings('model')}
              />}
              modelSwitching={modelSwitching || busy || sending}
              thinkingLevel={state.settings.provider.reasoning ?? 'high'}
              availableThinkingLevels={reasoningLevels(state.settings.provider)}
              hostReasoningControl={<ReasoningControl value={state.settings.provider.reasoning ?? 'high'} levels={reasoningLevels(state.settings.provider)} model={state.settings.provider.model}
                disabled={modelSwitching || busy || sending} saving={reasoningSaving} onChange={async reasoning => {
                  if (!await updateProvider({reasoning}, true)) throw new Error('Reasoning setting was not saved');
                }}/>}
              onThinkingLevelChange={(level) => {
                void updateProvider({
                  reasoning: (level === 'auto' ? 'high' : level) as ProviderSettings['reasoning'],
                });
              }}
              inputHistory={session?.messages
                .filter((message) => message.role === 'user')
                .map((message) => message.text)
                .reverse()}
              onBuiltinCommand={async (message) => {
                const name = message.trim();
                if (name === '/settings' || name === '/model') {
                  openSettings(name === '/model' ? 'model' : 'general');
                  return { handled: true };
                }
                if (name === '/workspace') {
                  openWorkspace();
                  return { handled: true };
                }
                if (name === '/mcp') { openSettings('mcp'); return { handled: true }; }
                if (name === '/new') {
                  await host.act('create_session', { workspaceId: workspace?.id ?? null });
                  return { handled: true };
                }
                if (name === '/compact') {
                  const accepted = await send('/compact', false);
                  return {
                    handled: true,
                    ...(accepted
                      ? {}
                      : { error: t('Could not start the task. Your draft is preserved.') }),
                  };
                }
                return { handled: false };
              }}
              onAttachFiles={(files) => {
                void upload(files);
              }}
              onLoadSlashCommands={() => loadCommands().catch(() => [])}
              slashCommands={[...new Map([...(state.runtimeCommands ?? commands), ...(state.skills ?? [])
                .filter(
                  (skill) =>
                    !skill.archived && skill.mode !== 'off' && !skillUnavailable(skill, state),
                )
                .map((skill) => ({
                  name: `skill:${skill.name}`,
                  description: t(skill.description),
                  source: 'skill' as const,
                }))].map(c => [c.name, c] as const)).values()]}
            />
            <ExtensionWidgets host={host} placement="belowEditor" />
            <ExtensionStatusBar host={host} />
            <div className="tide-progress-bar" aria-hidden="true" />
          </div>
        </fieldset>
        <div className="composer-footer" data-uploading={uploading || importing}>
          <div className="composer-footer-actions">
            <ConversationWorkspace host={host} onInspect={openWorkspace}
              disabled={sending || modelSwitching || reasoningSaving || uploading || importing} />
            <AccessModeControl host={host} disabled={busy || sending || modelSwitching} above />
          </div>
          <span>
            {uploading || importing
              ? t('Uploading files…')
              : t('Enter to send · Shift+Enter for a new line')}
          </span>
        </div>
        {!session?.messages.length && <div className="welcome-suggestions">
          {welcomeItems.map((item) => <span className="welcome-suggestion-wrap" key={item.label}>
            <button aria-label={t(item.label)} onClick={() => { input.current?.setText(t(item.text)); input.current?.focus(); }}>
              <item.icon size={15} strokeWidth={1.55}/><span><strong>{t(item.label)}</strong><small>{t(item.detail)}</small></span><ArrowRight size={13}/>
            </button>
          </span>)}
          {welcomeMode === 'code' && <button type="button" className="welcome-mode-jump" onClick={openWorkspace}>{t('Open project files')} ↗</button>}
          {welcomeMode === 'docs' && <button type="button" className="welcome-mode-jump" onClick={openFiles}>{t('Open files view')} ↗</button>}
        </div>}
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

export { SettingsPage } from './components/settings-page';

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
          if (native) void host.act('window_drag', { action: 'begin' }).catch(() => {});
        }}
        onPointerMove={(event) => {
          if (
            native &&
            event.buttons === 1 &&
            Math.hypot(event.clientX - down.current.x, event.clientY - down.current.y) > 5
          ) {
            dragged.current = true;
            void host.act('window_drag', { action: 'move' }).catch((error) => host.setError(String(error)));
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
            void host.act('open_window', { kind: 'workbench' }).catch(() => {});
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

const TerminalPanel = lazy(async () => ({
  default: (await import('./components/terminal-panel')).TerminalPanel,
}));
// Start the file read as soon as the module resolves, without the nested
// Suspense fallback delay. The editor stays out of the initial chat bundle.
type StudioModule = typeof import('./office/studio').default;
function OfficeStudio(props: Parameters<StudioModule>[0]) {
  const { t } = useTranslation();
  const [Studio, setStudio] = useState<StudioModule>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void import('./office/studio').then(
      (module) => { if (alive) setStudio(() => module.default); },
      () => { if (alive) setFailed(true); },
    );
    return () => { alive = false; };
  }, []);
  if (Studio) return <Studio {...props} />;
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t('Office editor')}>
      <div className={failed ? 'modal modal-heading' : 'modal-heading'}>
        {failed ? (
          <span role="alert">{t('Unable to open this file')}</span>
        ) : (
          <LoaderCircle className="spin" />
        )}
        <IconButton label={t('Close')} onClick={props.close}>
          <X size={18} />
        </IconButton>
      </div>
    </div>
  );
}
