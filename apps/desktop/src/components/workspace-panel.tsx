import { officeFormat } from '../../../../packages/contracts/src/office';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronRight,
  Code2,
  FileCode2,
  FileText,
  Presentation,
  Sheet,
  Folder,
  FolderOpen,
  GitBranch,
  RefreshCw,
  Save,
  Terminal,
  X,
} from 'lucide-react';
import type { Host } from '../use-host';
import './workspace.css';

interface Entry {
  name: string;
  path: string;
  directory: boolean;
  symlink: boolean;
}
function EntryIcon({ entry }: { entry: Entry }) {
  if (entry.directory) return <Folder size={15} />;
  switch (officeFormat(entry.path)) {
    case 'docx': return <FileText color="#367dc8" size={15} />;
    case 'pptx': return <Presentation color="#c65936" size={15} />;
    case 'xlsx': return <Sheet color="#23865b" size={15} />;
    default: return <FileCode2 size={15} />;
  }
}

interface Document {
  path: string;
  text: string;
  revision: string;
}
interface GitView {
  available: boolean;
  branch?: string;
  reason?: string;
  files: { path: string; status: string }[];
}

export function WorkspacePanel({
  visible,
  host,
  onOffice,
  onChat,
}: {
  visible: boolean;
  host: Host;
  onOffice: (path: string, workspaceId: string) => void;
  onChat: (prompt?: string) => void;
}) {
  const { t } = useTranslation();
  const state = host.state!;
  const id = state.activeSessionId;
  const workspace = state.sessions.find((item) => item.id === id)?.workspace;
  const busy = state.run?.status === 'running' || state.run?.status === 'starting';
  const fullAccess = state.settings.accessMode === 'full';
  const [path, setPath] = useState('.');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [document, setDocument] = useState<Document>();
  const [text, setText] = useState('');
  const [git, setGit] = useState<GitView>();
  const [diff, setDiff] = useState<{ path: string; working: string; staged: string }>();
  const [mode, setMode] = useState<'files' | 'changes'>('files');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorLoading, setEditorLoading] = useState(false);
  const [commandOverride, setCommandOverride] = useState<boolean>();
  const generation = useRef(0);
  const editorGeneration = useRef(0);
  const dirty = !!document && text !== document.text;
  const current = useRef({ id, root: workspace?.root, path });
  current.current = { id, root: workspace?.root, path };
  const act = <T,>(action: string, args: Record<string, unknown> = {}) =>
    host.act<T>('workspace_action', { sessionId: id, action, args });
  const refresh = async () => {
    if (!workspace) return;
    const stamp = ++generation.current;
    setLoading(true);
    try {
      const [files, changes] = await Promise.all([
        act<Entry[]>('workspace_files', { path }),
        act<GitView>('workspace_git'),
      ]);
      if (stamp !== generation.current) return;
      // ExFAT AppleDouble and Office lock files are metadata for the neighboring document.
      const names = new Set(files?.map(file => file.name));
      setEntries((files ?? []).filter(file => file.directory ||
        !(file.name.startsWith('._') && names.has(file.name.slice(2))) &&
        !(file.name.startsWith('~$') && officeFormat(file.name)) &&
        !/^\.~lock\..+#$/.test(file.name)));
      setGit(changes);
    } catch {
      /* Host displays the failure. */
    } finally {
      if (stamp === generation.current) setLoading(false);
    }
  };
  useEffect(() => {
    setDocument(undefined);
    setText('');
    setDiff(undefined);
    setPath('.');
    setEntries([]);
    setGit(undefined);
    setSaving(false);
    setEditorLoading(false);
    setCommandOverride(undefined);
    return () => {
      generation.current++;
      editorGeneration.current++;
    };
  }, [id, workspace?.root]);
  useEffect(() => {
    if (visible) void refresh();
  }, [id, workspace?.root, path, busy, visible]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const mayLeave = () => !dirty || window.confirm(t('Discard unsaved edits?'));
  const open = async (file: string) => {
    if (saving || !mayLeave()) return;
    const stamp = ++editorGeneration.current;
    setEditorLoading(true);
    const captured = { id, root: workspace?.root };
    try {
      const value = await act<Document>('workspace_read', { path: file });
      if (
        stamp !== editorGeneration.current ||
        current.current.id !== captured.id ||
        current.current.root !== captured.root ||
        !value
      )
        return;
      setDocument(value);
      setText(value.text);
      setDiff(undefined);
    } catch {
      /* Keep the previous document. */
    } finally {
      if (stamp === editorGeneration.current) setEditorLoading(false);
    }
  };
  const showDiff = async (file: string) => {
    if (saving || !mayLeave()) return;
    const stamp = ++editorGeneration.current;
    setEditorLoading(true);
    const captured = { id, root: workspace?.root };
    try {
      const result = await act<{ working: string; staged: string }>('workspace_git', {
        path: file,
      });
      if (
        stamp !== editorGeneration.current ||
        current.current.id !== captured.id ||
        current.current.root !== captured.root ||
        !result
      )
        return;
      setDiff({ path: file, working: result.working ?? '', staged: result.staged ?? '' });
      setDocument(undefined);
      setText('');
    } catch {
      /* Host displays the failure. */
    } finally {
      if (stamp === editorGeneration.current) setEditorLoading(false);
    }
  };
  const save = async () => {
    if (!document || busy || saving || editorLoading) return;
    const stamp = ++editorGeneration.current;
    const captured = { id, root: workspace?.root };
    setSaving(true);
    try {
      const value = await act<Document>('workspace_save', {
        path: document.path,
        text,
        revision: document.revision,
      });
      if (
        stamp !== editorGeneration.current ||
        current.current.id !== captured.id ||
        current.current.root !== captured.root
      )
        return;
      if (value) {
        setDocument(value);
        setText(value.text);
      }
      await refresh();
    } catch {
      /* Preserve the user's unsaved text on a revision conflict. */
    } finally {
      if (stamp === editorGeneration.current) setSaving(false);
    }
  };
  return (
    <section className="workspace-panel">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{t('Local workspace')}</div>
          <h1>{t('Your project. Within reach.')}</h1>
          <p>{t('Choose a folder to edit Office documents, collect research notes or work with Pi on code.')}</p>
        </div>
        <button
          className="button primary"
          disabled={busy}
          onClick={() => {
            if (mayLeave()) void host.act('choose_workspace', { sessionId: id }).catch(() => {});
          }}
        >
          <FolderOpen size={16} />
          {t(workspace ? 'Change folder' : 'Open project folder')}
        </button>
      </div>
      {!workspace ? (
        <div className="workspace-empty">
          <div className="workspace-orbit">
            <Code2 size={36} />
          </div>
          <h2>{t('One folder for your project.')}</h2>
          <p>
            {t(
              'Pi can read, search, edit and create source files in your chosen folder. Each workspace can hold multiple conversations.',
            )}
          </p>
          <div className="workspace-features">
            <span>
              <FileCode2 size={16} />
              {t('Office and code')}
            </span>
            <span>
              <GitBranch size={16} />
              {t('Review changes')}
            </span>
            <span>
              <Terminal size={16} />
              {t('Run project tests')}
            </span>
          </div>
        </div>
      ) : (
        <>
          <div className="workspace-banner">
            <FolderOpen size={20} />
            <div>
              <strong>{workspace.name}</strong>
              <code>{workspace.root}</code>
            </div>
            <button className="button small" onClick={() => onChat()}>
              <Code2 size={14} />
              {t('Code with Pi')}
            </button>
            <button
              className="icon-button"
              aria-label={t('Close workspace')}
              disabled={busy}
              onClick={() => {
                if (mayLeave())
                  void host
                    .act('configure_workspace', { sessionId: id, commands: false, close: true })
                    .catch(() => {});
              }}
            >
              <X size={15} />
            </button>
          </div>
          <label className={`workspace-command-toggle ${fullAccess || workspace.commands ? 'enabled' : ''}`}>
            <Terminal size={18} />
            <span>
              <strong>{t('Allow local commands')}</strong>
              <small>
                {t(
                  fullAccess ? 'Enabled by Full access. Your previous setting is restored when you switch back.' : 'Commands run as your OS user, starting in this folder. They can access other files and the network; this is not a sandbox. This setting applies to all conversations in this workspace.',
                )}
              </small>
            </span>
            <input
              type="checkbox"
              checked={fullAccess || (commandOverride ?? workspace.commands)}
              disabled={busy || fullAccess || commandOverride !== undefined}
              onChange={(event) => {
                const commands = event.target.checked;
                setCommandOverride(commands);
                void host
                  .act('configure_workspace', { sessionId: id, commands })
                  .catch(() => {})
                  .finally(() => setCommandOverride(undefined));
              }}
            />
          </label>
          <div className="workspace-surface">
            <aside className="workspace-explorer">
              <div className="workspace-explorer-tabs">
                <button
                  className={mode === 'files' ? 'active' : ''}
                  onClick={() => setMode('files')}
                >
                  {t('Project files')}
                </button>
                <button
                  className={mode === 'changes' ? 'active' : ''}
                  onClick={() => setMode('changes')}
                >
                  {t('Changes')}
                  {git?.files?.length ? ` ${git.files.length}` : ''}
                </button>
                <button
                  className="icon-button"
                  aria-label={t('Refresh')}
                  disabled={loading}
                  onClick={() => void refresh()}
                >
                  <RefreshCw size={13} className={loading ? 'spin' : ''} />
                </button>
              </div>
              {mode === 'files' ? (
                <>
                  <div className="workspace-breadcrumb">
                    <button onClick={() => setPath('.')}>{workspace.name}</button>
                    {path !== '.' && (
                      <>
                        <ChevronRight size={12} />
                        <button
                          onClick={() => setPath(path.split('/').slice(0, -1).join('/') || '.')}
                        >
                          ..
                        </button>
                        <span>{path}</span>
                      </>
                    )}
                  </div>
                  <div className="workspace-file-list">
                    {entries.map((entry) => (
                      <button
                        key={entry.path}
                        className={document?.path === entry.path ? 'active' : ''}
                        title={entry.path}
                        onClick={() => {
                          if (entry.directory) setPath(entry.path);
                          else if (officeFormat(entry.path) && state.settings.capabilities.office)
                            onOffice(entry.path, workspace.id);
                          else void open(entry.path);
                        }}
                      >
                        <EntryIcon entry={entry} />
                        <span>
                          {entry.name}
                          {entry.symlink ? ' ↗' : ''}
                        </span>
                        {entry.directory && <ChevronRight size={12} />}
                      </button>
                    ))}
                    {!entries.length && <p>{t('No files in this folder.')}</p>}
                  </div>
                </>
              ) : (
                <>
                  <div className="workspace-breadcrumb">
                    <GitBranch size={13} />
                    {git?.branch || 'Git'}
                  </div>
                  <div className="workspace-file-list">
                    {!git?.available && (
                      <p>
                        {t(git?.reason ?? 'Git is unavailable or this folder is not a repository.')}
                      </p>
                    )}
                    {git?.available && !git.files.length && <p>{t('Working tree is clean.')}</p>}
                    {git?.files.map((file) => (
                      <button
                        key={file.path}
                        onClick={() =>
                          file.status === '??' ? void open(file.path) : void showDiff(file.path)
                        }
                      >
                        <span className="git-file-status">{file.status}</span>
                        <span>{file.path}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </aside>
            <div className="workspace-editor">
              <div className="workspace-editor-heading">
                <span>
                  <FileCode2 size={14} />
                  {document?.path || diff?.path || t('Source preview')}
                  {dirty && <b title={t('Unsaved changes')}>●</b>}
                </span>
                <div>
                  {document && (
                    <button
                      className="icon-button"
                      aria-label={t('Reload file')}
                      disabled={saving}
                      onClick={() => void open(document.path)}
                    >
                      <RefreshCw size={14} />
                    </button>
                  )}
                  {document && (
                    <button
                      className="button small primary"
                      disabled={!dirty || busy || saving || editorLoading}
                      onClick={() => void save()}
                    >
                      <Save size={13} />
                      {t(saving ? 'Saving…' : 'Save file')}
                    </button>
                  )}
                </div>
              </div>
              {document ? (
                <textarea
                  className="workspace-source"
                  aria-label={t('Source editor')}
                  spellCheck={false}
                  value={text}
                  readOnly={busy || saving || editorLoading}
                  onChange={(event) => setText(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === 's') {
                      event.preventDefault();
                      void save();
                    }
                  }}
                />
              ) : diff ? (
                <div className="workspace-diff">
                  {[
                    ['Unstaged changes', diff.working],
                    ['Staged changes', diff.staged],
                  ].map(
                    ([label, value]) =>
                      value && (
                        <section key={label}>
                          <h3>{t(label)}</h3>
                          <pre>
                            {value.split('\n').map((line, index) => (
                              <span
                                key={index}
                                className={
                                  line.startsWith('+')
                                    ? 'addition'
                                    : line.startsWith('-')
                                      ? 'deletion'
                                      : ''
                                }
                              >
                                {line}
                                {'\n'}
                              </span>
                            ))}
                          </pre>
                        </section>
                      ),
                  )}
                  {!diff.working && !diff.staged && (
                    <p>{t('No text diff is available. The file may be binary or only renamed.')}</p>
                  )}
                </div>
              ) : (
                <div className="workspace-preview-empty">
                  <FileCode2 size={32} />
                  <p>{t('Choose a file to inspect or edit.')}</p>
                  <button
                    className="button small"
                    onClick={() =>
                      onChat(
                        t(
                          'Inspect this project, explain its structure, and identify the most useful next improvement. Do not modify files yet.',
                        ),
                      )
                    }
                  >
                    {t('Ask Pi to explore this project')}
                  </button>
                </div>
              )}
            </div>
          </div>
          <p className="workspace-footnote">
            {t(
              'Edits change your project files directly. Review the diff and use Git to keep versions.',
            )}
          </p>
        </>
      )}
    </section>
  );
}
