import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  Folder,
  FolderPlus,
  List,
  ListTree,
  MessageCircle,
  Plus,
  SquarePen,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Workspace } from '@dlow-pet/contracts';
import type { Host } from '../use-host';
import './workspace-navigation.css';
import { Modal } from './floating-panel';
import { AnimatedSelect } from './animated-select';

export function WorkspaceNavigation({
  host,
  onConversation,
  onReveal,
  shortcuts,
  activeView = true,
}: {
  host: Host;
  onConversation: () => void;
  onReveal: () => void;
  shortcuts?: ReactNode;
  activeView?: boolean;
}) {
  const { t } = useTranslation();
  const state = host.state!;
  const active = state.sessions.find((session) => session.id === state.activeSessionId);
  const workspaces = state.workspaces ?? [];
  const { recent, byWorkspace } = useMemo(() => {
    const recent = state.sessions
      .filter(session => !session.isDraft)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const byWorkspace = new Map<string | undefined, typeof recent>();
    for (const session of recent) {
      const key = session.workspace?.id;
      const group = byWorkspace.get(key);
      if (group) group.push(session);
      else byWorkspace.set(key, [session]);
    }
    return { recent, byWorkspace };
  }, [state.sessions]);
  const [collapsed, setCollapsed] = useState<Set<string>>(
    () =>
      new Set(
        workspaces
          .filter(
            (workspace) =>
              !byWorkspace.has(workspace.id),
          )
          .map((workspace) => workspace.id),
      ),
  );
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const [grouped, setGrouped] = useState(() => {
    try { return localStorage.getItem('dlow-sidebar-grouping') === 'workspaces'; } catch { return false; }
  });
  useEffect(() => { if (searchOpen) search.current?.focus(); }, [searchOpen]);
  const search = useRef<HTMLInputElement>(null);
  const term = query.trim().toLocaleLowerCase();
  const groups = useMemo(() => {
    const categories = grouped ? [...workspaces, null] : [undefined];
    return categories.map(workspace => {
      const sessions = workspace === undefined ? recent : byWorkspace.get(workspace?.id) ?? [];
      const name = workspace === undefined
        ? t('Recent conversations')
        : workspace?.name ?? t('Personal conversations');
      const matches = !term || name.toLocaleLowerCase().includes(term) ? sessions :
        sessions.filter(session =>
          (session.workspace?.name ?? t('Personal conversations')).toLocaleLowerCase().includes(term)
          || (session.title || t('New conversation')).toLocaleLowerCase().includes(term)
        );
      return { workspace, name, sessions, matches };
    }).filter(group => !term || group.matches.length);
  }, [grouped, workspaces, recent, byWorkspace, term, t]);
  const [creating, setCreating] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiving, setArchiving] = useState('');
  const [selected, setSelected] = useState('');
  const [removal, setRemoval] = useState<{ kind: 'session' | 'workspace'; id: string; name: string }>();
  const [removing, setRemoving] = useState(false);
  const remove = async () => {
    if (!removal || removing) return;
    setRemoving(true);
    try {
      await host.act(removal.kind === 'session' ? 'delete_session' : 'remove_workspace', { id: removal.id });
      setRemoval(undefined);
    } catch { /* Host displays the error and keeps confirmation available for retry. */ }
    finally { setRemoving(false); }
  };
  const dialogElement = useRef<HTMLElement>(null);
  const archiveButton = useRef<HTMLButtonElement>(null);
  const archived = state.archivedSessions ?? [];
  const busy = state.run?.status === 'running' || state.run?.status === 'starting';
  useEffect(() => {
    setCollapsed((previous) => {
      const key = active?.workspace?.id ?? 'general';
      if (!previous.has(key)) return previous;
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
  }, [state.activeSessionId, active?.workspace?.id]);
  useEffect(() => {
    if (!activeView) return;
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key !== 'k' && key !== 'n') return;
      event.preventDefault();
      if (event.repeat || event.isComposing || document.querySelector(
        'dialog[open], [role="dialog"][aria-modal="true"], .modal-backdrop',
      )) return;
      if (key === 'k') {
        onReveal();
        setSearchOpen(true);
        requestAnimationFrame(() => search.current?.focus());
        return;
      }
      setSelected(active?.workspace?.id ?? '');
      setDialog(true);
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [activeView, active?.workspace?.id, onReveal]);
  useEffect(() => {
    if (!dialog && !archiveOpen) return;
    const previous = document.activeElement;
    dialogElement.current?.querySelector<HTMLElement>('select, button')?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDialog(false);
        setArchiveOpen(false);
      }
      if (event.key !== 'Tab') return;
      const controls = dialogElement.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), select:not(:disabled)',
      );
      if (!controls?.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('keydown', close);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [dialog, archiveOpen]);
  const changeArchive = async (id: string, archived: boolean) => {
    if (archiving) return;
    setArchiving(id);
    try {
      await host.act('set_session_archived', { id, archived });
      if (archived) archiveButton.current?.focus();
      else {
        setArchiveOpen(false);
        onConversation();
      }
    } catch {
      /* Host displays the error; leave the conversation and dialog intact. */
    } finally {
      setArchiving('');
    }
  };
  const create = async (workspaceId: string) => {
    if (creating) return;
    setCreating(true);
    try {
      await host.act('create_session', { workspaceId: workspaceId || null });
      setDialog(false);
      onConversation();
    } catch {
      /* Host displays the error. */
    } finally {
      setCreating(false);
    }
  };
  const add = async () => {
    if (creating || busy) return;
    setCreating(true);
    try {
      const workspace = await host.act<Workspace>('choose_workspace', { sessionId: null });
      if (workspace) {
        setGrouped(true);
        await host.act('create_session', { workspaceId: workspace.id });
        setDialog(false);
        onConversation();
      }
    } catch {
      /* Host displays the error. */
    } finally {
      setCreating(false);
    }
  };
  return (
    <div className="workspace-navigation">
      <div className="sidebar-actions"><button
        className="new-chat"
        aria-label={t('New conversation')}
        onClick={() => {
          setSelected(active?.workspace?.id ?? '');
          setDialog(true);
        }}
      >
        <SquarePen size={18} strokeWidth={1.7} />
        {t('New chat')}
        <span aria-hidden="true">{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ N' : 'Ctrl N'}</span>
      </button>
      <button ref={searchToggle} type="button" className="sidebar-search-toggle icon-button" aria-label={t('Search conversations')} title={t('Search conversations')} aria-expanded={searchOpen} onClick={() => { setSearchOpen(!searchOpen); if (searchOpen) setQuery(''); }}><Search size={18} /></button></div>
      {searchOpen && <label className="session-search"><Search size={14}/><input ref={search} type="search" aria-label={t('Search conversations')}
        placeholder={t('Search conversations')} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') { setQuery(''); setSearchOpen(false); searchToggle.current?.focus(); event.stopPropagation(); } }}/>
        {!query && <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>}
      </label>}
      {shortcuts}
      <div className="project-list-heading">
        <span>{t(grouped ? 'Workspaces' : 'Recent conversations')}</span>
        <div><button type="button" className="icon-button" aria-label={t('Group conversations by workspace')} aria-pressed={grouped} title={t('Group conversations by workspace')} onClick={() => { const value = !grouped; setGrouped(value); try { localStorage.setItem('dlow-sidebar-grouping', value ? 'workspaces' : 'recent'); } catch { /* Keep the current view without storage. */ } }}>{grouped ? <List size={15} /> : <ListTree size={15} />}</button>
        <button
          className="icon-button"
          aria-label={t('Add workspace')}
          title={t('Add workspace')}
          disabled={busy || creating}
          onClick={() => void add()}
        >
          <FolderPlus size={16} />
        </button>
        </div>
      </div>
      <div className="project-groups">
        {term && !groups.length && <p className="session-search-empty">{t('No matching conversations')}</p>}
        {groups.map(({ workspace, name, sessions, matches }) => {
          const id = workspace === undefined ? 'recent' : workspace?.id ?? 'general';
          const expanded = workspace === undefined || !!term || !collapsed.has(id);
          return (
            <section
              className={`project-group ${active?.workspace?.id === workspace?.id ? 'current' : ''}`}
              key={id}
              data-workspace-id={id}
            >
              {workspace !== undefined && <div className="project-group-heading">
                <button
                  className="project-disclosure"
                  aria-expanded={expanded}
                  title={workspace?.root ?? name}
                  onClick={() =>
                    setCollapsed((previous) => {
                      const next = new Set(previous);
                      if (next.has(id)) next.delete(id);
                      else next.add(id);
                      return next;
                    })
                  }
                >
                  {workspace ? <Folder size={15} /> : <MessageCircle size={15} />}
                  <span>{name}</span>
                  <small>{sessions.length}</small>
                  <ChevronDown size={13} className={expanded ? '' : 'collapsed'} />
                </button>
                {workspace && <button className="project-remove icon-button" aria-label={t('Remove workspace {{name}}', { name })} title={t('Remove workspace')} disabled={busy || removing}
                  onClick={() => setRemoval({kind:'workspace',id:workspace.id,name})}><Trash2 size={13}/></button>}
                <button
                  className="project-new icon-button"
                  aria-label={t('New conversation in {{name}}', { name })}
                  title={t('New conversation in {{name}}', { name })}
                  disabled={creating}
                  onClick={() => void create(workspace?.id ?? '')}
                >
                  <Plus size={14} />
                </button>
              </div>}
              {expanded && (
                <div className={`project-conversations ${workspace === undefined ? 'flat' : ''}`}>
                  {matches.map((session) => (
                    <div
                      className={`conversation-row ${session.id === state.activeSessionId ? 'selected' : ''}`}
                      key={session.id}
                    >
                      <button
                        className={`project-conversation ${session.id === state.activeSessionId ? 'selected' : ''}`}
                        aria-label={session.title || t('New conversation')}
                        aria-description={workspace === undefined ? session.workspace?.name : undefined}
                        aria-current={session.id === state.activeSessionId ? 'page' : undefined}
                        title={session.title || t('New conversation')}
                        onClick={() => {
                          void host
                            .act('select_session', { id: session.id })
                            .then(onConversation)
                            .catch(() => {});
                        }}
                      >
                        <span>{session.title || t('New conversation')}{workspace === undefined && session.workspace && <small className="recent-workspace-label">{session.workspace.name}</small>}</span>
                        {state.run?.sessionId === session.id && busy && (
                          <span className="conversation-running-indicator" aria-hidden="true">
                            <svg
                              className="wave-loader"
                              viewBox="0 0 20 10"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                            >
                              <path className="wave-track" d="M1 6 C 4 1, 7 1, 10 5 C 13 9, 16 9, 19 4" />
                              <path className="wave-flow" d="M1 6 C 4 1, 7 1, 10 5 C 13 9, 16 9, 19 4" />
                            </svg>
                          </span>
                        )}
                      </button>
                      <button className="conversation-delete icon-button" aria-label={t('Delete {{name}}', {name:session.title || t('New conversation')})} title={t('Delete conversation')}
                        disabled={removing || (busy && state.run?.sessionId === session.id)} onClick={() => setRemoval({kind:'session',id:session.id,name:session.title || t('New conversation')})}><Trash2 size={14}/></button>
                      <button
                        className="conversation-archive icon-button"
                        aria-label={t('Archive {{name}}', {
                          name: session.title || t('New conversation'),
                        })}
                        title={t('Archive conversation')}
                        disabled={!!archiving || (busy && state.run?.sessionId === session.id)}
                        onClick={() => void changeArchive(session.id, true)}
                      >
                        <Archive size={14} />
                      </button>
                    </div>
                  ))}
                  {!sessions.length && (
                    <button
                      className="project-empty"
                      disabled={creating}
                      onClick={() => void create(workspace?.id ?? '')}
                    >
                      {t('Start a conversation')}
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
      <button ref={archiveButton} className="archived-link" onClick={() => setArchiveOpen(true)}>
        <Archive size={15} />
        <span>{t('Archived conversations')}</span>
        {archived.length > 0 && <small>{archived.length}</small>}
      </button>
      {archiveOpen &&
        createPortal(
          <div className="new-session-backdrop" onClick={() => setArchiveOpen(false)}>
            <section
              ref={dialogElement}
              className="new-session-dialog archive-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="archive-title"
              onClick={(event) => event.stopPropagation()}
            >
              <header>
                <h2 id="archive-title">{t('Archived conversations')}</h2>
                <button
                  className="icon-button"
                  aria-label={t('Close')}
                  onClick={() => setArchiveOpen(false)}
                >
                  <X size={18} />
                </button>
              </header>
              <p>{t('Out of the sidebar, kept on your computer. Restore anytime.')}</p>
              <div className="archive-list">
                {!archived.length && (
                  <div className="archive-empty">
                    <Archive size={28} />
                    <strong>{t('No archived conversations')}</strong>
                    <span>
                      {t('Use the archive icon beside a conversation to tidy your sidebar.')}
                    </span>
                  </div>
                )}
                {archived.map((session) => (
                  <div className="archive-row" key={session.id} data-session-id={session.id}>
                    <span className="archive-row-icon">
                      <MessageCircle size={17} />
                    </span>
                    <div>
                      <strong>{session.title || t('New conversation')}</strong>
                      <small>
                        {session.workspaceName || t('Conversations without a project')} ·{' '}
                        {new Intl.DateTimeFormat(
                          state.settings.language === 'zh' ? 'zh-CN' : 'en-US',
                          { month: 'short', day: 'numeric' },
                        ).format(session.archivedAt)}
                      </small>
                    </div>
                    <button className="icon-button" aria-label={t('Delete {{name}}', {name:session.title || t('New conversation')})} title={t('Delete conversation')} disabled={removing}
                      onClick={() => setRemoval({kind:'session',id:session.id,name:session.title || t('New conversation')})}><Trash2 size={15}/></button>
                    <button
                      className="button small"
                      disabled={!!archiving}
                      aria-label={t('Restore {{name}}', {
                        name: session.title || t('New conversation'),
                      })}
                      onClick={() => void changeArchive(session.id, false)}
                    >
                      <ArchiveRestore size={15} />
                      {t('Restore')}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          </div>,
          document.body,
        )}
      <Modal open={!!removal} label={t(removal?.kind === 'workspace' ? 'Remove workspace' : 'Delete conversation')} onClose={() => { if (!removing) setRemoval(undefined); }}>
        <div className="conversation-confirm">
          <header><Trash2 size={20}/><h2>{t(removal?.kind === 'workspace' ? 'Remove workspace' : 'Delete conversation')}</h2></header>
          <strong>{removal?.name}</strong>
          <p>{t(removal?.kind === 'workspace' ? 'Conversations will move out of this workspace. Files on your computer will stay where they are.' : 'This will permanently delete this conversation and its local attachment copies. Exported files and project files will be kept.')}</p>
          <p>{t(removal?.kind === 'workspace' ? 'The project notebook and local versions of project documents will also be deleted.' : 'Local versions of attachments and notes stored only in this conversation will also be deleted.')}</p>
          <footer><button className="button" disabled={removing} onClick={() => setRemoval(undefined)}>{t('Cancel')}</button><button className="button danger" disabled={removing} onClick={() => void remove()}>{t(removing ? 'Removing…' : removal?.kind === 'workspace' ? 'Remove workspace' : 'Delete conversation')}</button></footer>
        </div>
      </Modal>
      {dialog &&
        createPortal(
          <div className="new-session-backdrop" onClick={() => setDialog(false)}>
            <section
              ref={dialogElement}
              className="new-session-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="new-session-title"
              onClick={(event) => event.stopPropagation()}
            >
              <header>
                <h2 id="new-session-title">{t('New conversation')}</h2>
                <button
                  className="icon-button"
                  aria-label={t('Close')}
                  onClick={() => setDialog(false)}
                >
                  <X size={18} />
                </button>
              </header>
              <p>{t('Choose where this conversation belongs.')}</p>
              <label className="field">
                {t('Workspace for this conversation')}
                <AnimatedSelect label={t('Workspace for this conversation')} value={selected} onChange={setSelected}
                  options={[{value:'',label:t('Conversations without a project')},...workspaces.map(w=>({value:w.id,label:w.name,detail:w.root}))]}/>
              </label>
              {selected && (
                <code className="new-session-path">
                  {workspaces.find((workspace) => workspace.id === selected)?.root}
                </code>
              )}
              <footer>
                <button className="button" disabled={busy || creating} onClick={() => void add()}>
                  <FolderPlus size={15} />
                  {t('Add workspace')}
                </button>
                <button
                  className="button primary"
                  disabled={creating}
                  onClick={() => void create(selected)}
                >
                  <Plus size={15} />
                  {t('Create conversation')}
                </button>
              </footer>
            </section>
          </div>,
          document.body,
        )}
    </div>
  );
}

export function ConversationWorkspace({
  host, onInspect, disabled = false,
}: { host: Host; onInspect: () => void; disabled?: boolean }) {
  const { t } = useTranslation();
  const state = host.state!;
  const session = state.sessions.find((session) => session.id === state.activeSessionId);
  const workspace = session?.workspace;
  const busy = disabled || state.run?.status === 'running' || state.run?.status === 'starting';
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [pending, setPending] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const options = [
    { id: '', name: t('Conversations without a project'), root: '' },
    ...state.workspaces,
  ];
  const selected = Math.max(
    0,
    options.findIndex((item) => item.id === (workspace?.id ?? '')),
  );
  useEffect(() => {
    setOpen(false);
  }, [state.activeSessionId, busy]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!picker.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const choose = async (id: string) => {
    setOpen(false);
    button.current?.focus();
    if (busy || pending || id === (workspace?.id ?? '')) return;
    setPending(true);
    try {
      await host.act('select_workspace', {
        sessionId: state.activeSessionId,
        workspaceId: id || null,
      });
    } catch {
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="conversation-workspace">
      <Folder size={15} />
      <div className="workspace-picker" ref={picker}>
        <button
          ref={button}
          type="button"
          className="workspace-picker-trigger"
          role="combobox"
          aria-label={t('Conversation workspace')}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? 'conversation-workspace-options' : undefined}
          aria-activedescendant={open ? `workspace-choice-${highlight}` : undefined}
          data-value={workspace?.id ?? ''}
          disabled={busy || pending}
          title={workspace?.root ?? t('Conversations without a project')}
          onClick={() => {
            setHighlight(selected);
            setOpen((value) => !value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' || event.key === 'Tab') {
              setOpen(false);
              return;
            }
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              event.preventDefault();
              if (!open) {
                setHighlight(selected);
                setOpen(true);
                return;
              }
              setHighlight((current) =>
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? options.length - 1
                    : (current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) %
                      options.length,
              );
            }
            if (open && ['Enter', ' '].includes(event.key)) {
              event.preventDefault();
              void choose(options[highlight].id);
            }
          }}
        >
          <span>{workspace?.name ?? t('Personal workspace')}</span>
          <ChevronDown size={13} />
        </button>
        {open && (
          <div className="workspace-picker-menu">
            <div id="conversation-workspace-options" role="listbox" aria-label={t('Conversation workspace')}>
            {options.map((item, index) => (
              <button
                type="button"
                role="option"
                id={`workspace-choice-${index}`}
                key={item.id}
                className={highlight === index ? 'highlighted' : ''}
                aria-selected={item.id === (workspace?.id ?? '')}
                data-value={item.id}
                title={item.root || undefined}
                onPointerMove={() => setHighlight(index)}
                onClick={() => void choose(item.id)}
              >
                {item.id ? <Folder size={15} /> : <MessageCircle size={15} />}
                <span>{item.name}</span>
                {item.id === (workspace?.id ?? '') && <Check size={14} />}
              </button>
            ))}
            </div><div className="workspace-picker-actions"><button className="text-button" onClick={() => { setOpen(false); onInspect(); }}><FolderPlus size={14}/>{t(workspace ? 'Project files' : 'Add workspace')}</button></div>
          </div>
        )}
      </div>
    </div>
  );
}
