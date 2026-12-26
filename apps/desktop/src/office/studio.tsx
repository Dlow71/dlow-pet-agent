import { DefensePanel } from './defense-panel';
import { useDocumentGuard } from '../components/use-document-guard';
import { defensePlan, type DefenseSlide } from '../../../../packages/contracts/src/defense';
import {
  Component,
  Suspense,
  lazy,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { configureFontCdn } from '@betteroffice/fonts';
import {
  ArchiveRestore,
  Check,
  ChevronLeft,
  Download,
  History,
  LoaderCircle,
  PanelRight,
  Save,
  X,
  FileText,
  Presentation,
  Sheet,
} from 'lucide-react';
import type { HostSnapshot, Workspace } from '@dlow-pet/contracts';
import {
  officeFormat,
  reviewAnswer,
  reviewChange,
  type OfficeChange,
  reviewRequest,
  type OfficeAnswer,
  type OfficeSource,
  type OfficeVersion,
  type OfficeFile,
  type DiskIssue,
} from '../../../../packages/contracts/src/office';
import { command } from '../host';
import { type Editor, type Piece, type Slice, warnings } from './document';
import { processFile } from './jobs';
import { Library } from './library';
import { Review, type Proposal } from './review';
import { Navigator } from './navigator';
import './studio.css';

configureFontCdn({ baseUrl: false, remote: 'off' });
const loadEditor = {
  docx: () => import('./word-view'),
  pptx: () => import('./slide-view'),
  xlsx: () => import('./sheet-view'),
};
const editors = {
  docx: lazy(loadEditor.docx),
  xlsx: lazy(loadEditor.xlsx),
  pptx: lazy(loadEditor.pptx),
};
class CanvasBoundary extends Component<
  { children: ReactNode; fail: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.fail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

type Props = {
  source: OfficeSource;
  state: HostSnapshot;
  sessionId: string;
  workspace?: Workspace | null;
  connect?: () => void;
  close: () => void;
  openDeck: (id: string) => void;
};
type Snapshot = OfficeFile & { pieces: Piece[]; loaded: Uint8Array; generation: number };
const actions = {
  draft: 'Auto draft',
  manual: 'Saved version',
  original: 'Before overwrite',
  restore: 'Restored version',
  revision: 'AI revision',
};
const tabs = ['Review', 'Navigate', 'Sources', 'Versions'] as const;
type Tab = (typeof tabs)[number];

export default function Studio({
  source,
  state,
  sessionId,
  workspace,
  connect,
  close,
  openDeck,
}: Props) {
  const { t, i18n } = useTranslation();
  // Quick chat shares the active conversation. Never remount a live editor
  // or reassign an unsaved notebook to another project when that changes.
  const switched = sessionId !== state.activeSessionId;
  const archived = switched && state.archivedSessions?.some((s) => s.id === sessionId);
  const paused =
    switched || workspace?.id !== state.sessions.find((s) => s.id === sessionId)?.workspace?.id;
  const [returning, setReturning] = useState(false);
  async function resumeEditing() {
    if (returning) return;
    setReturning(true);
    try {
      if (archived) await command('set_session_archived', { id: sessionId, archived: false });
      if (switched) await command('select_session', { id: sessionId });
      else await command('select_workspace', { sessionId, workspaceId: workspace?.id ?? null });
      setError('');
    } catch (e) {
      report(e);
    } finally {
      setReturning(false);
    }
  }
  const zh = i18n.language.startsWith('zh');
  const [doc, setDoc] = useState<Snapshot>();
  const [tab, setTab] = useState<Tab>('Review');
  const compact = useMemo(() => window.matchMedia('(max-width: 899px)'), []);
  const [narrow, setNarrow] = useState(compact.matches);
  const [docked, setDocked] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const visible = narrow ? drawer : docked;
  const show = (open: boolean) => (compact.matches ? setDrawer(open) : setDocked(open));
  const studio = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLElement>(null);
  const scrollpane = useRef<HTMLDivElement>(null);
  const [openedLibrary, setOpenedLibrary] = useState(false);
  const [noteDirty, setNoteDirty] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(true);
  const [autosaving, setAutosaving] = useState(false);
  const [previews, setPreviews] = useState<OfficeChange[]>([]);
  const [requestId, setRequestId] = useState('');
  const [available, setAvailable] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [scope, setScope] = useState<Slice[]>([]);
  const [slides, setSlides] = useState<DefenseSlide[]>();
  const [deckId, setDeckId] = useState('');
  const [issue, setIssue] = useState<DiskIssue>();
  const [manual, setManual] = useState(false);
  const [proposal, setProposal] = useState<Proposal>();
  const [undo, setUndo] = useState<Snapshot>();
  const [resume, setResume] = useState<OfficeVersion>();
  const reviewing = manual || !!requestId || !!slides || !!proposal;
  useLayoutEffect(() => {
    studio.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const resize = () => {
      setNarrow(compact.matches);
      // Keep an active editor reachable while switching into split view.
      const active = reviewing || !!rail.current?.contains(document.activeElement);
      setDrawer(compact.matches && active);
      if (!compact.matches && active) setDocked(true);
    };
    compact.addEventListener('change', resize);
    return () => compact.removeEventListener('change', resize);
  }, [compact, reviewing]);
  useLayoutEffect(() => {
    if (scrollpane.current) scrollpane.current.scrollTop = 0;
  }, [tab, manual, !!requestId, !!slides, !!proposal, doc?.generation]);
  const active = useRef(true);
  const editor = useRef<Editor | undefined>(undefined);
  const generation = useRef(0);
  const editing = useRef(0);
  const saving = useRef(false);
  const request = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveRef = useRef<(auto: boolean) => void>(() => {});
  const abort = useRef<AbortController | null>(null);
  const format = officeFormat(doc?.name ?? '') ?? 'docx';
  const Icon = { docx: FileText, xlsx: Sheet, pptx: Presentation }[format];
  const invoke = <T,>(action: string, data = {}) =>
    command<T>('office_action', { action, sessionId, source, ...data });
  const priorDraft = useRef('');
  const head = doc?.versions[0]?.id ?? null;
  const call = <T,>(action: string, bytes: Uint8Array, kind?: string) =>
    invoke<T>(action, {
      bytes,
      kind,
      base: doc!.base,
      head,
      preserveDraft: head === priorDraft.current,
    });
  function report(e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    setError(t(message.replace(/^.*?Error:\s*/, '').slice(0, 240)));
  }
  const probeSequence = useRef(0);
  async function checkDisk(manualCheck = false) {
    if (paused || !doc || !('path' in source)) return;
    const n = ++probeSequence.current;
    try {
      const problem = await invoke<DiskIssue | null>('status', { base: doc.base });
      if (!active.current || n !== probeSequence.current) return;
      setIssue(problem ?? undefined);
      if (manualCheck) {
        setError('');
        setStatus(problem ? '' : t('The original file is available.'));
      }
    } catch (e) {
      if (manualCheck) report(e);
    }
  }
  useEffect(() => {
    if (paused || !doc || !('path' in source)) return;
    const recheck = () => {
      void checkDisk();
    };
    window.addEventListener('focus', recheck);
    return () => {
      window.removeEventListener('focus', recheck);
      probeSequence.current++;
    };
  }, [doc?.base, paused]);
  function go(next: Tab) {
    if (next === 'Versions') void checkDisk();
    setTab(next);
    show(true);
    if (next === 'Sources') setOpenedLibrary(true);
  }
  function cancel() {
    if (request.current) void invoke('cancel', { id: request.current }).catch(() => {});
    request.current = '';
    setRequestId('');
  }
  function resetScope() {
    setScope((list) => (list.some((p) => !p.external) ? list.filter((p) => p.external) : list));
    setProposal(undefined);
    setSlides(undefined);
    setStatus('');
  }
  function load(file: OfficeFile, pieces: Piece[]) {
    generation.current++;
    clearTimeout(timer.current);
    editor.current = undefined;
    setAvailable(false);
    setFallback(false);
    setDirty(false);
    setDoc({ ...file, pieces, generation: generation.current, loaded: file.bytes });
    resetScope();
  }
  useEffect(() => {
    const controller = new AbortController();
    abort.current = controller;
    active.current = true;
    void (async () => {
      try {
        // Fetch the editor code while the host validates the file and checks
        // for other editors. Do not pass it bytes until validation completes.
        const hint =
          'path' in source
            ? source.path
            : state.assets.find((asset) => asset.id === source.assetId)?.name;
        const expected = officeFormat(hint ?? '');
        if (expected) void loadEditor[expected]().catch(() => {});
        const file = await invoke<OfficeFile>('open');
        if (controller.signal.aborted) return;
        const kind = officeFormat(file.name);
        if (kind && kind !== expected) void loadEditor[kind]().catch(() => {});
        const indexed = await processFile(file, controller.signal);
        if (controller.signal.aborted) return;
        setIssue(file.issue);
        load(file, indexed.pieces);
        const last = file.versions[0];
        if (last?.kind === 'draft') priorDraft.current = last.id;
        if (last && last.kind !== 'original') setResume(last);
      } catch (e) {
        if (!controller.signal.aborted) report(e);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    })();
    return () => {
      controller.abort();
      active.current = false;
      clearTimeout(timer.current);
      if (request.current) void invoke('cancel', { id: request.current }).catch(() => {});
    };
  }, []);
  useDocumentGuard(
    'office',
    manual || dirty || noteDirty || (busy && !!doc) || !!requestId || !!proposal || !!slides,
  );

  async function run(job: (assertFresh: () => void) => Promise<void>, background = false) {
    if (saving.current || request.current) return;
    const stamp = editing.current;
    const assertFresh = () => {
      if (!active.current || stamp !== editing.current) throw new Error('Review scope changed');
    };
    saving.current = true;
    if (background) setAutosaving(true);
    else setBusy(true);
    setError('');
    setStatus('');
    try {
      await job(assertFresh);
    } catch (e) {
      // A newer keystroke has already scheduled the next autosave.
      if (!background || editing.current === stamp) report(e);
    } finally {
      saving.current = false;
      setBusy(false);
      setAutosaving(false);
    }
  }

  // Export remains available even when the local version store is full.
  async function serialize(file: Snapshot) {
    if (!dirty) return { bytes: file.bytes, pieces: file.pieces };
    if (!editor.current) throw new Error('Editor unavailable');
    const bytes = await editor.current.save();
    const { pieces } = await processFile(
      { name: file.name, bytes, previous: file.bytes },
      abort.current?.signal,
    );
    return { bytes, pieces };
  }
  // Keep the editor mounted on a manual save, so undo, cursor and scroll position survive.
  async function save(auto: boolean) {
    if (paused || !doc || manual || proposal || slides || (!dirty && auto)) return;
    if (saving.current || request.current) {
      if (auto) schedule();
      return;
    }
    await run(async (fresh) => {
      const { bytes, pieces } = await serialize(doc);
      fresh();
      const versions = await call<OfficeVersion[]>('checkpoint', bytes, auto ? 'draft' : 'manual');
      setDoc({ ...doc, bytes, pieces, versions });
      fresh();
      setDirty(false);
      setResume(undefined);
      setStatus(t(auto ? 'Draft saved' : 'Version saved'));
    }, auto);
  }
  saveRef.current = (auto) => void save(auto);
  function schedule() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => saveRef.current(true), 2400);
  }
  useEffect(() => {
    if (paused) clearTimeout(timer.current);
    else if (dirty) schedule();
  }, [paused, dirty]);
  function changed() {
    if (!editor.current) return;
    editing.current++;
    setDirty(true);
    setUndo(undefined);
    setResume(undefined);
    resetScope();
    cancel();
    schedule();
  }
  const surface = useMemo(() => {
    if (!doc) return null;
    const View = editors[format],
      stamp = doc.generation;
    const fail = () => {
      if (stamp === generation.current) {
        setFallback(true);
        setAvailable(false);
        go('Navigate');
      }
    };
    return (
      <CanvasBoundary key={stamp} fail={fail}>
        <Suspense fallback={<LoaderCircle className="spin" />}>
          <View
            bytes={doc.loaded}
            zh={zh}
            ready={(api) => {
              if (stamp === generation.current) {
                editor.current = api;
                setAvailable(true);
              }
            }}
            change={() => {
              if (stamp === generation.current) changed();
            }}
            fail={fail}
            save={() => saveRef.current(false)}
          />
        </Suspense>
      </CanvasBoundary>
    );
  }, [doc?.generation, format, zh]);

  function add(incoming: Slice[], focus = false) {
    if (manual || proposal || slides || request.current)
      return report(new Error('Finish the current review first'));
    if (!incoming.length) return report(new Error('Select text first'));
    const merged = new Map(scope.map((s) => [s.key, s]));
    for (const s of incoming) {
      const previous = merged.get(s.key);
      // Never silently upgrade a reference or expand a previously selected sentence.
      if (
        previous &&
        !s.external &&
        (previous.editable !== s.editable ||
          previous.offset !== s.offset ||
          previous.text !== s.text)
      ) {
        if (incoming.length === 1)
          return report(new Error('Remove the existing selection for this passage first'));
        continue;
      }
      merged.set(s.key, s);
    }
    const next = [...merged.values()];
    if (next.length > 80 || next.filter((p) => p.editable).length > 24)
      return report(new Error('Selection too large'));
    setError('');
    setScope(next);
    setStatus(t('Selection updated'));
    if (focus) go('Review');
  }
  async function capture(editable: boolean) {
    if (!doc || !editor.current) return report(new Error('Editor unavailable'));
    if (dirty) return report(new Error('Save changes before selecting'));
    try {
      const stamp = editing.current;
      const selection = await editor.current.capture(doc.pieces);
      if (stamp !== editing.current) throw new Error('Review scope changed');
      add(
        selection.map((s) => ({ ...s, editable: editable && s.editable })),
        true,
      );
    } catch (e) {
      report(e);
    }
  }
  async function locate(piece: Piece | Slice) {
    if ('external' in piece && piece.external) return;
    const target = doc?.pieces.find((p) => p.key === piece.key);
    if (!target || !editor.current || dirty) return report(new Error('Cannot locate selection'));
    try {
      await editor.current.reveal(target);
      if (narrow) setDrawer(false);
    } catch (e) {
      report(e);
    }
  }
  async function ask(instruction: string, defense = false) {
    if (saving.current || request.current || dirty) return;
    const id = crypto.randomUUID();
    setError('');
    setStatus('');
    setPreviews([]);
    setRequestId(id);
    request.current = id;
    let unsubscribe: (() => void) | undefined;
    try {
      const input = reviewRequest({
        instruction,
        passages: defense
          ? scope.map((p) => ({ ...p, editable: false }))
          : scope.map((p, i) => ({
              ...p,
              draft: proposal?.answer.changes.find((change) => change.id === i + 1)?.after,
            })),
        format,
        language: zh ? 'zh' : 'en',
        defense,
      });
      if (!defense)
        unsubscribe = window.dlowDesktop?.on('office-preview', (raw) => {
          const event = raw as { id: string; change: OfficeChange };
          if (!active.current || request.current !== id || event?.id !== id) return;
          try {
            const change = reviewChange(input, event.change);
            setPreviews((previous) =>
              previous.some((c) => c.id === change.id) ? previous : [...previous, change],
            );
          } catch {
            /* Only a complete validated answer can be applied. */
          }
        });
      const result = await invoke<OfficeAnswer>('review', { id, input });
      if (request.current !== id || !active.current) return;
      if (defense) {
        setSlides(defensePlan(result, scope.length));
        go('Review');
        return;
      }
      const answer = reviewAnswer(input, JSON.stringify(result));
      const selected = answer.changes
        .filter((c) => !warnings(format, c.before, c.after).length)
        .map((c) => c.id);
      setProposal({
        manual: false,
        answer,
        selected,
        previous: proposal ? { ...proposal, previous: undefined } : undefined,
      });
      go('Review');
    } catch (e) {
      if (request.current === id) report(e);
    } finally {
      unsubscribe?.();
      if (request.current === id) {
        request.current = '';
        setRequestId('');
      }
    }
  }
  function createSlides() {
    if (!slides || !doc) return;
    void run(async () => {
      const plan = defensePlan(slides, scope.length);
      const labels = scope.map((s) =>
        s.external ? s.label : doc.name.slice(-150) + ' · ' + s.label,
      );
      const asset = await invoke<{ id: string }>('defense', { slides: plan, labels });
      setSlides(undefined);
      setDeckId(asset.id);
    });
  }
  function apply(tracked: boolean) {
    if (!doc || !proposal || dirty) return;
    const edits = proposal.answer.changes
      .filter((c) => proposal.selected.includes(c.id))
      .map((c) => ({ selection: scope[c.id - 1], replacement: c.after }));
    void run(async (fresh) => {
      const result = await processFile(
        { name: doc.name, bytes: doc.bytes, edits, tracked },
        abort.current?.signal,
      );
      fresh();
      const bytes = result.bytes!;
      if (tracked) {
        if (await call('export', bytes, 'tracked')) setStatus(t('Tracked copy exported'));
        return;
      }
      const versions = await call<OfficeVersion[]>(
        'checkpoint',
        bytes,
        proposal.manual ? 'manual' : 'revision',
      );
      fresh();
      setUndo(doc);
      setResume(undefined);
      load({ ...doc, bytes, versions }, result.pieces);
      setStatus(t('Verified and applied'));
      go('Review');
    });
  }

  function restore(version?: OfficeVersion) {
    if (!doc || dirty || (!version && !undo)) return;
    void run(async (fresh) => {
      const bytes = version
        ? await invoke<Uint8Array>('history', { version: version.id })
        : undo!.bytes;
      const { pieces } = await processFile({ name: doc.name, bytes }, abort.current?.signal);
      fresh();
      const versions = await call<OfficeVersion[]>('checkpoint', bytes, 'restore');
      fresh();
      setUndo(doc);
      setResume(undefined);
      load({ ...doc, bytes, versions }, pieces);
      setStatus(t('Restored to working copy'));
      go('Review');
    });
  }
  function reopen(recover = false) {
    if (dirty || manual || proposal || slides) return;
    void run(async (fresh) => {
      const file = await invoke<OfficeFile>(recover ? 'recover' : 'open');
      const result = await processFile(file, abort.current?.signal);
      fresh();
      probeSequence.current++;
      const previous = file.versions[0];
      if (previous?.kind === 'draft') priorDraft.current = previous.id;
      setResume(!recover && previous?.kind !== 'original' ? previous : undefined);
      setUndo(undefined);
      setIssue(file.issue);
      load(file, result.pieces);
      if (recover) setStatus(t('Restored to working copy'));
      go('Review');
    });
  }
  function replace() {
    if (
      !doc ||
      dirty ||
      !window.confirm(
        doc.name +
          '\n\n' +
          t(
            'Replace the project file? Save and close it in any other app first. The previous file will be kept in Versions.',
          ),
      )
    )
      return;
    void run(async (fresh) => {
      const result = await call<Pick<OfficeFile, 'base' | 'versions'>>('replace', doc.bytes).catch(
        (e) => {
          void checkDisk();
          throw e;
        },
      );
      probeSequence.current++;
      setIssue(undefined);
      fresh();
      setDoc({ ...doc, ...result });
      setStatus(t('Project file updated'));
    });
  }
  function dismiss() {
    if (
      (manual || dirty || noteDirty || proposal || requestId || slides) &&
      !window.confirm(t('Close and discard unsaved edits, notes and pending suggestions?'))
    )
      return;
    cancel();
    close();
  }
  const locked = paused || busy || autosaving || manual || !!requestId || !!slides;
  const quietStatus = [t('Selection updated'), t('Draft saved'), t('Version saved')].includes(
    status,
  );
  return (
    <section
      ref={studio}
      tabIndex={-1}
      className="office-studio"
      role="dialog"
      aria-modal="true"
      aria-label={t('Office editor')}
      onKeyDown={(e) => {
        if (
          narrow &&
          visible &&
          e.key === 'Escape' &&
          !e.nativeEvent.isComposing &&
          !e.defaultPrevented
        ) {
          e.stopPropagation();
          setDrawer(false);
          toggle.current?.focus({ preventScroll: true });
        }
      }}
    >
      <header className="os-top">
        <button disabled={busy && !!doc} onClick={dismiss} title={t('Back')} aria-label={t('Back')}>
          <ChevronLeft size={18} />
        </button>
        {doc && <Icon size={19} className={'os-' + format} />}
        <b title={doc?.name}>{doc?.name || t('Office editor')}</b>
        <small role="status" data-dirty={dirty} title={dirty ? t('Unsaved changes') : undefined}>
          {dirty ? t('Unsaved changes') : quietStatus ? status : t('Working copy')}
        </small>
        {(busy || autosaving) && <LoaderCircle size={15} className="spin" />}
        <span className="os-space" />
        {doc && (
          <>
            <button
              disabled={locked || !!proposal}
              onClick={() => void save(false)}
              title={t('Save version')}
              aria-label={t('Save version')}
            >
              <Save size={15} />
              <span>{t('Save version')}</span>
            </button>
            <button
              disabled={locked}
              className="os-primary"
              title={t('Save a copy')}
              aria-label={t('Save a copy')}
              onClick={() =>
                void run(async (fresh) => {
                  const { bytes } = await serialize(doc);
                  fresh();
                  if (await call('export', bytes))
                    setStatus(
                      t(dirty ? 'Copy exported. Local edits are still pending.' : 'Copy exported'),
                    );
                })
              }
            >
              <Download size={15} />
              <span>{t('Save a copy')}</span>
            </button>
            <button
              disabled={paused}
              onClick={() => go('Versions')}
              title={t('Versions')}
              aria-label={t('Versions')}
            >
              <History size={17} />
            </button>
            <button
              ref={toggle}
              onClick={() => show(!visible)}
              aria-expanded={visible}
              title={t('Toggle sidebar')}
              aria-label={t('Toggle sidebar')}
            >
              <PanelRight size={17} />
              {narrow && <span>{t(tab)}</span>}
            </button>
          </>
        )}
      </header>
      {paused && (
        <div className="os-message os-conflict os-paused" role="status">
          <span>
            {t(
              archived
                ? 'The original conversation is archived. Restore it to continue editing.'
                : switched
                  ? 'Editing paused. Return to the original conversation to keep these edits there.'
                  : 'Editing paused. Reconnect the original project to continue.',
            )}
          </span>
          <button disabled={returning} onClick={() => void resumeEditing()}>
            {t(
              archived
                ? 'Restore conversation'
                : switched
                  ? 'Return to conversation'
                  : workspace
                    ? 'Restore project'
                    : 'Return to personal space',
            )}
          </button>
        </div>
      )}
      {!paused && doc && issue && (
        <div className="os-message os-conflict" role="status">
          <span>
            {t(
              {
                busy: 'Another editor may have this file open. Keep editing this copy. Save and close the original in Word or WPS before writing back.',
                readonly:
                  'The original may be locked or read-only. Keep editing this copy or save it elsewhere.',
                changed:
                  'The original changed. Save a copy or reopen the disk version. Your local versions are kept.',
                missing:
                  'The original is unavailable. Reconnect the drive or save a copy elsewhere.',
              }[issue],
            )}
          </span>
          <button disabled={busy} onClick={() => void checkDisk(true)}>
            {t('Check again')}
          </button>
          {issue === 'changed' && (
            <button disabled={locked || dirty || !!proposal} onClick={() => reopen()}>
              {t('Open disk version')}
            </button>
          )}
        </div>
      )}
      {!paused && deckId && (
        <div className="os-message">
          <Presentation size={15} />
          <span>{t('Presentation saved to this conversation')}</span>
          <button
            disabled={locked || dirty || noteDirty || !!proposal}
            onClick={() => openDeck(deckId)}
          >
            {t('Open presentation')}
          </button>
          <button onClick={() => setDeckId('')} aria-label={t('Dismiss')}>
            <X size={14} />
          </button>
        </div>
      )}
      {(error || (!paused && ((!quietStatus && status) || resume || undo))) && (
        <div className="os-message" data-error={!!error} role={error ? 'alert' : 'status'}>
          {!error && <Check size={14} />}
          <span>
            {!error && resume && status && status + ' · '}
            {error ||
              (resume
                ? t(
                    resume.base === doc?.base
                      ? 'A local working copy is available.'
                      : 'The disk file changed. A separate local version is available.',
                  )
                : status)}
          </span>
          {resume && !error && (
            <button disabled={locked || dirty || !!proposal} onClick={() => restore(resume)}>
              {t('Restore copy')}
            </button>
          )}
          {undo && !error && (
            <button disabled={locked || dirty || !!proposal} onClick={() => restore()}>
              {t('Undo revision')}
            </button>
          )}
          <button
            aria-label={t('Dismiss')}
            onClick={() => {
              setError('');
              if (!error) {
                setStatus('');
                setResume(undefined);
                setUndo(undefined);
              }
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <div className="os-layout" inert={paused}>
        <div
          className="os-canvas"
          inert={busy || reviewing}
          onPointerDownCapture={() => {
            if (narrow && visible) setDrawer(false);
          }}
        >
          {!doc ? (
            <div className="os-loading">
              {busy ? (
                t('Reading file…')
              ) : (
                <div className="os-retry">
                  <p>{t('Unable to open this file')}</p>
                  <button onClick={() => reopen()}>{t('Retry')}</button>
                  {'path' in source && (
                    <button onClick={() => reopen(true)}>{t('Try last saved version')}</button>
                  )}
                </div>
              )}
            </div>
          ) : fallback ? (
            <div className="os-reading">
              <p className="os-info">
                {t('Visual editor unavailable. You can still review indexed text.')}
              </p>
              {doc.pieces.slice(0, 500).map((p) => (
                <p key={p.key}>
                  <small>{p.label}</small> {p.text}
                </p>
              ))}
            </div>
          ) : (
            surface
          )}
        </div>
        {doc && (
          <aside ref={rail} hidden={!visible} className="os-rail">
            <nav>
              {tabs.map((key) => (
                <button key={key} data-on={key === tab} onClick={() => go(key)}>
                  {t(key)}
                  {key === 'Review' && scope.length ? ' ' + scope.length : ''}
                </button>
              ))}
            </nav>
            <div className="os-scrollpane" inert={busy} ref={scrollpane}>
              {dirty && (tab === 'Navigate' || tab === 'Versions') && (
                <div className="os-info">
                  {t('Save changes before selecting')}{' '}
                  <button disabled={locked} onClick={() => void save(false)}>
                    {t('Save version')}
                  </button>
                </div>
              )}
              <div hidden={tab !== 'Review'} className="os-pane">
                {!available && !fallback && <small>{t('Loading editor…')}</small>}
                {slides ? (
                  <DefensePanel
                    connect={connect}
                    slides={slides}
                    scope={scope}
                    model={state.settings.provider.model}
                    update={setSlides}
                    pending={!!requestId}
                    ask={(text) => ask(text, true)}
                    cancel={cancel}
                    create={createSlides}
                  />
                ) : (
                  <Review
                    connect={connect}
                    available={available}
                    dirty={dirty}
                    previews={previews}
                    key={doc.generation}
                    setManual={setManual}
                    defense={() => setSlides([])}
                    format={format}
                    scope={scope}
                    proposal={proposal}
                    model={state.settings.provider.model}
                    pending={!!requestId}
                    capture={capture}
                    browse={() => go('Navigate')}
                    remove={(i) => setScope((list) => list.filter((_, j) => i !== j))}
                    locate={locate}
                    ask={ask}
                    cancel={cancel}
                    propose={setProposal}
                    apply={apply}
                  />
                )}
              </div>
              {!dirty && tab === 'Navigate' && (
                <div className="os-pane">
                  <Navigator
                    pieces={doc.pieces}
                    format={format}
                    add={add}
                    locate={locate}
                    selected={scope}
                  />
                </div>
              )}
              {!dirty && tab === 'Versions' && (
                <div className="os-pane">
                  <div className="os-heading">
                    <History size={16} />
                    {t('Local versions')}
                  </div>
                  <p className="os-info">
                    {t(
                      'Autosave keeps a draft. Save up to ten checkpoints. Export a new file to share your work.',
                    )}
                  </p>
                  {'path' in source && (
                    <button
                      disabled={
                        locked ||
                        !!proposal ||
                        !!issue ||
                        !!resume ||
                        !head ||
                        doc.versions[0]?.kind === 'original' ||
                        doc.versions[0]?.base !== doc.base
                      }
                      onClick={replace}
                    >
                      {t('Replace project file')}
                    </button>
                  )}
                  {doc.versions.map((v) => (
                    <article key={v.id} className="os-block">
                      <strong>{t(actions[v.kind])}</strong>
                      <small>
                        {new Date(v.created).toLocaleString(i18n.language)} ·{' '}
                        {Math.ceil(v.size / 1024)} KB
                      </small>
                      <div className="os-line">
                        <button disabled={locked || !!proposal} onClick={() => restore(v)}>
                          <ArchiveRestore size={13} />
                          {t('Restore copy')}
                        </button>
                        <button
                          disabled={locked}
                          onClick={() =>
                            void run(async () => {
                              const b = await invoke<Uint8Array>('history', { version: v.id });
                              if (await call('export', b)) setStatus(t('Copy exported'));
                            })
                          }
                        >
                          {t('Save a copy')}
                        </button>
                      </div>
                    </article>
                  ))}
                  {!!head && (
                    <button
                      disabled={locked || !!proposal}
                      onClick={() => {
                        if (window.confirm(t('Delete local versions for this file?')))
                          void run(async () => {
                            await invoke('clear', { head });
                            setDoc({ ...doc, versions: [] });
                            setResume(undefined);
                            setUndo(undefined);
                          });
                      }}
                    >
                      {t('Clear local versions')}
                    </button>
                  )}
                </div>
              )}
              {openedLibrary && (
                <div className="os-pane" hidden={tab !== 'Sources'}>
                  <Library
                    sessionId={sessionId}
                    workspace={workspace}
                    current={dirty ? [] : doc.pieces}
                    locate={locate}
                    state={state}
                    source={source}
                    add={add}
                    report={report}
                    onDirty={setNoteDirty}
                  />
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}
