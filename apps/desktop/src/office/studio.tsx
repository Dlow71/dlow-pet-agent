import { ScopeChoice } from './scope-choice';
import {
  evidenceOnly,
  markSample,
  prepareScope,
  writingScope,
  type ScopeChange,
} from './review-scope';
import { VersionCompare } from './version-compare';
import { TextView } from './text-view';
import { WordReader } from './word-reader';
import { matchFeedback, progressAfterReplies } from './feedback';
import { ReplyPane, type DraftReplies } from './reply-pane';
import type { WordReply } from '../../../../packages/contracts/src/word-replies';
import { FeedbackPanel, type FeedbackJump } from './feedback-panel';
import type { PageTarget, PdfReference } from './pdf-view';
import type { FeedbackEntry } from '../../../../packages/contracts/src/feedback';
import { DefensePanel } from './defense-panel';
import { paperSlide } from './paper-slide';
import { leadingPicture, type PaperObject } from './figure-index';
import { useDocumentGuard } from '../components/use-document-guard';
import { placedTable, wordSource, selectedRange } from './slide-tables';
import { rangeSlide, initialView, cleanSlide, inspectSlide, type DeckView } from './defense-draft';
import { SlideStage } from './slide-proof';
import './defense.css';
import type { DraftSlide } from './defense-draft';
import { defensePlan } from '../../../../packages/contracts/src/defense';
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
  PencilLine,
  MessageSquareText,
  Save,
  X,
  FileText,
  Presentation,
  Sheet,
} from 'lucide-react';
import type { Asset, HostSnapshot, Workspace } from '@dlow-pet/contracts';
import {
  deskFormat,
  officeFormat,
  reviewAnswer,
  reviewPassages,
  reviewChange,
  type OfficeChange,
  reviewRequest,
  type OfficeAnswer,
  type OfficeSource,
  type OfficeLink,
  type OfficeVersion,
  type OfficeFile,
  type DiskIssue,
} from '../../../../packages/contracts/src/office';
import { command } from '../host';
import {
  wordParagraph,
  select,
  type Editor,
  type ComparedVersion,
  type Piece,
  type Indexed,
  type Slice,
  warnings,
} from './document';
import { processFile } from './jobs';
import { Library } from './library';
import { Review, type Proposal } from './review';
import { Navigator } from './navigator';
import './studio.css';
import './feedback.css';

configureFontCdn({ baseUrl: false, remote: 'off' });
const loadEditor = {
  docx: () => import('./word-view'),
  pptx: () => import('./slide-view'),
  xlsx: () => import('./sheet-view'),
};
const PdfView = lazy(() => import('./pdf-view'));
const editors = {
  docx: lazy(loadEditor.docx),
  xlsx: lazy(loadEditor.xlsx),
  pptx: lazy(loadEditor.pptx),
};

function prepareWordLayout(size: number, signal: AbortSignal) {
  if (navigator.hardwareConcurrency < 4 || size > 4 * 1024 * 1024 || signal.aborted) return;
  void loadEditor
    .docx()
    .then((view) => view.prepareLayout(signal))
    .catch(() => {}); // The editor can still start its own worker on mount.
}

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
  link?: OfficeLink;
  state: HostSnapshot;
  sessionId: string;
  workspace?: Workspace | null;
  connect?: () => void;
  configure?: () => void;
  close: () => void;
  openDeck: (id: string) => void;
  attached: string[];
  onChat: (assets: Asset[], prompt: string) => void;
};
type Snapshot = OfficeFile &
  Pick<Indexed, 'pieces' | 'feedback' | 'quickReview'> & {
    indexed?: boolean;
    // Hash of the currently verified bytes. The opened source's hash (base)
    // remains stable while the working copy, drafts and history change.
    checksum: string;
    loaded: Uint8Array;
    generation: number;
  };
const actions = {
  draft: 'Auto draft',
  manual: 'Saved version',
  original: 'Before overwrite',
  restore: 'Restored version',
  revision: 'AI revision',
};
const tabs = ['Review', 'Navigate', 'Sources', 'Feedback', 'Versions'] as const;
type Tab = (typeof tabs)[number];

export default function Studio({
  source,
  link,
  state,
  sessionId,
  workspace,
  connect,
  configure,
  close,
  attached,
  onChat,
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
  const [openChecks, setOpenChecks] = useState(false);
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
  const [openedFeedback, setOpenedFeedback] = useState(false);
  const [jump, setJump] = useState<FeedbackJump>();
  const [companion, setCompanion] = useState<PdfReference>();
  const [pageTarget, setPageTarget] = useState<PageTarget>();
  const [textTarget, setTextTarget] = useState<{
    key: string;
    comment?: string;
    changed?: { offset: number; text: string };
  }>();
  const [readingSize, setReadingSize] = useState(17);
  const [reading, setReading] = useState(false);
  const readerRef = useRef<(paragraph?: string) => void>(() => {});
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
  const evidence = useMemo(() => evidenceOnly(scope), [scope]);
  const [pendingScope, setPendingScope] = useState<
    ScopeChange & { after?: (next: Slice[]) => void }
  >();
  const choice = pendingScope?.base === scope ? pendingScope : undefined;
  const [slides, setSlides] = useState<DraftSlide[]>();
  const [deck, setDeck] = useState<DeckView>(initialView);
  const pageIndex = Math.max(0, Math.min(deck.index, (slides?.length ?? 0) - 1));
  const proofs = useMemo(
    () => slides?.map((s, index) => inspectSlide(s, deck.design, index, slides.length, zh)) ?? [],
    [slides, deck.design, zh],
  );
  const showingDeck = !!slides?.length && deck.preview && tab === 'Review';
  function viewPage(state: Partial<DeckView>) {
    setDeck((old) => ({ ...old, ...state }));
    if (state.preview && narrow) show(false);
  }
  const [savedDeck, setSavedDeck] = useState<{
    asset: Pick<Asset, 'id' | 'name'>;
    slides: DraftSlide[];
  }>();
  // The draft carries source indices into this exact selection. Never
  // reconnect them to a new selection, or keep an unused picture cache.
  useEffect(() => setSavedDeck(undefined), [scope, doc?.generation]);
  const [issue, setIssue] = useState<DiskIssue>();
  const [manual, setManual] = useState(false);
  const [proposal, setProposal] = useState<Proposal>();
  const [undo, setUndo] = useState<Snapshot & { replyId?: string }>();
  const [comparison, setComparison] = useState<ComparedVersion>();
  const [comparedThread, setComparedThread] = useState<{ id: string }>();
  useLayoutEffect(() => {
    setComparedThread(undefined);
  }, [doc?.generation, tab, comparison, dirty]);
  const [focusChange, setFocusChange] = useState<string>();
  const [resume, setResume] = useState<OfficeVersion>();
  const [reply, setReply] = useState<DraftReplies>();
  const pendingReply = !!reply?.pending;
  const reviewing = manual || !!requestId || !!slides || !!proposal || !!reply;
  useLayoutEffect(() => {
    studio.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const resize = () => {
      setNarrow(compact.matches);
      // Keep an active editor reachable while switching into split view.
      const active =
        reviewing || (!!comparison && visible) || !!rail.current?.contains(document.activeElement);
      setDrawer(compact.matches && active);
      if (!compact.matches && active) setDocked(true);
    };
    compact.addEventListener('change', resize);
    return () => compact.removeEventListener('change', resize);
  }, [compact, reviewing, !!comparison, visible]);
  useLayoutEffect(() => {
    if (scrollpane.current) scrollpane.current.scrollTop = 0;
  }, [
    tab,
    reply?.id,
    manual,
    !!requestId,
    !!slides,
    !!slides?.length,
    pageIndex,
    !!proposal,
    doc?.generation,
    comparison,
    choice,
  ]);
  const active = useRef(true);
  const editor = useRef<Editor | undefined>(undefined);
  const generation = useRef(0);
  const editing = useRef(0);
  const saving = useRef(false);
  const request = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveRef = useRef<(auto: boolean) => void>(() => {});
  const abort = useRef<AbortController | null>(null);
  const format = deskFormat(doc?.name ?? '') ?? 'docx';
  const sheetRange = useMemo(
    () =>
      slides && doc && !doc.reviewOnly && format === 'xlsx'
        ? selectedRange(doc.name, evidence, doc.pieces)
        : undefined,
    [!!slides, doc, evidence, format],
  );
  const deckSources =
    deck.groupRange && slides?.length && sheetRange ? [sheetRange.source] : evidence;
  const pdf = format === 'pdf';
  const readOnly = pdf || !!doc?.reviewOnly;
  const textMode = readOnly || !!doc?.quickReview;
  const indexing = !!doc?.quickReview && !doc.indexed && !fallback;
  const [locating, setLocating] = useState(false);
  const locateSequence = useRef(0);
  const pendingLocation = useRef<{ piece: Piece; comment?: string } | undefined>(undefined);
  // Keep the indexed passage beside the reply, including at narrow widths.
  // Use only the original OOXML anchor. Repeated text need not be unique.
  const inspecting = tab === 'Versions' && comparison && !dirty ? comparedThread : undefined;
  const anchorId = reply?.id ?? inspecting?.id;
  const replyPassage = useMemo(() => {
    if (!anchorId || !doc) return;
    const entry = doc.feedback?.entries.find((e) => e.id === anchorId);
    if (!entry) return;
    const { piece, selection } = matchFeedback(doc.pieces, entry, false);
    if (!piece || !piece.text.replaceAll('\ufffc', '').trim()) return;
    return { piece, target: { key: piece.key, comment: entry.id, changed: selection } };
  }, [anchorId, inspecting, doc?.feedback, doc?.pieces]);
  const followReply = !!replyPassage && !reply?.layout;
  const readerVisible = reply ? followReply : followReply || reading;
  const sideBySide = !companion && format === 'docx' && !showingDeck;
  const shownFeedback = companion?.feedback ?? doc?.feedback;
  const marks = useMemo(
    () => shownFeedback?.entries.filter((e) => !e.parentId).length ?? 0,
    [shownFeedback],
  );
  const Icon = { docx: FileText, xlsx: Sheet, pptx: Presentation, pdf: FileText }[format];
  const invoke = <T,>(action: string, data = {}) =>
    command<T>('office_action', { action, sessionId, source, ...data });
  const priorDraft = useRef('');
  const head = doc?.versions[0]?.id ?? null;
  const call = <T,>(
    action: string,
    bytes: Uint8Array,
    kind?: string,
    replyProgress?: { from: string; to: string }[],
  ) =>
    invoke<T>(action, {
      bytes,
      kind,
      base: doc!.base,
      head,
      preserveDraft: head === priorDraft.current,
      replyProgress,
    });
  function report(e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    setError(t(message.replace(/^.*?Error:\s*/, '').slice(0, 240)));
  }
  const probeSequence = useRef(0);
  async function checkDisk(manualCheck = false) {
    if (paused || !doc || readOnly || !('path' in source)) return;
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
    if (paused || !doc || readOnly || !('path' in source)) return;
    const recheck = () => {
      void checkDisk();
    };
    window.addEventListener('focus', recheck);
    return () => {
      window.removeEventListener('focus', recheck);
      probeSequence.current++;
    };
  }, [doc?.base, paused]);
  function go(next: Tab, checks = false, referenceKey?: string) {
    setOpenChecks(checks);
    if (next === 'Versions' || next === 'Navigate') setCompanion(undefined);
    if (next === 'Versions') {
      setFocusChange(referenceKey);
      void checkDisk();
    }
    setTab(next);
    show(true);
    if (next === 'Sources') setOpenedLibrary(true);
    if (next === 'Feedback') setOpenedFeedback(true);
  }
  function showFeedback(id?: string) {
    if (id) setJump({ id });
    go('Feedback');
  }
  function cancel() {
    if (request.current) void invoke('cancel', { id: request.current }).catch(() => {});
    request.current = '';
    setRequestId('');
  }
  function resetScope() {
    setPendingScope(undefined);
    setScope((list) =>
      list.some((p) => !p.external || p.feedback || p.comparison || p.styleOnly)
        ? list.filter((p) => p.external && !p.feedback && !p.comparison && !p.styleOnly)
        : list,
    );
    setProposal(undefined);
    setSlides(undefined);
    setStatus('');
  }
  function load(
    file: OfficeFile,
    { pieces, feedback, quickReview }: Indexed,
    keepPreview = false,
    checksum = file.base,
  ) {
    generation.current++;
    setComparison(undefined);
    clearTimeout(timer.current);
    editor.current = undefined;
    setAvailable(false);
    setFallback(false);
    setReading(false);
    setDirty(false);
    pendingLocation.current = undefined;
    locateSequence.current++;
    setLocating(false);
    setTextTarget(undefined);
    setDoc({
      ...file,
      pieces,
      feedback,
      quickReview: keepPreview || quickReview,
      indexed: keepPreview,
      generation: generation.current,
      loaded: file.bytes,
      checksum,
    });
    resetScope();
  }
  // Keep the quick reader interactive while an isolated worker checks the
  // editable paragraph identities. No editor canvas or model is needed here.
  useEffect(() => {
    if (!doc?.quickReview || doc.indexed || doc.reviewOnly) return;
    const controller = new AbortController();
    const { generation: stamp, pieces: before } = doc;
    void processFile({ name: doc.name, bytes: doc.bytes }, controller.signal)
      .then((full) => {
        if (controller.signal.aborted || generation.current !== stamp) return;
        const map = new Map(before.map((p, i) => [p.key, i]));
        const rebind = (key: string) => {
          const index = map.get(key);
          if (index === undefined) return;
          const part = wordParagraph(full.pieces, index + 1);
          if (part?.text.replaceAll('\ufffc', '') === before[index].text) return part.key;
        };
        setTextTarget((old) => {
          const key = old && rebind(old.key);
          return key ? { ...old, key } : undefined;
        });
        setScope((items) =>
          items.map((p) => {
            if (p.external) return p;
            const key = rebind(p.key);
            return key ? { ...p, key } : { ...p, external: 'snapshot' };
          }),
        );
        setDoc((old) =>
          old?.generation === stamp ? { ...old, pieces: full.pieces, indexed: true } : old,
        );
      })
      .catch((error) => {
        if (!controller.signal.aborted && generation.current === stamp) {
          setFallback(true);
          report(error);
        }
      });
    return () => controller.abort();
  }, [doc?.generation]);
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
        // Start one empty layout worker while the separate indexer reads
        // the body. Only a document opening in layout mode needs one.
        const indexed = await processFile(
          { ...file, preferQuickReview: true },
          controller.signal,
          () => prepareWordLayout(file.bytes.byteLength, controller.signal),
        );
        if (controller.signal.aborted) return;
        setIssue(file.issue);
        load(file, indexed);
        if (
          file.reviewOnly ||
          indexed.quickReview ||
          indexed.feedback?.format === 'pdf' ||
          indexed.feedback?.entries.some((e) => e.kind === 'comment')
        ) {
          setTab('Feedback');
          setOpenedFeedback(true);
        }
        if (file.hasOriginal && !link?.feedback && !file.reviewOnly) setTab('Versions');
        // A result in chat can outlive several revisions. An annotation ID
        // is only meaningful on the exact file that produced the result.
        if (link?.version && !file.base.startsWith(link.version)) {
          setError(
            t(
              'The file changed after this result. Check the latest document before relying on a location.',
            ),
          );
        } else if (link?.submission && indexed.feedback?.format === 'docx') {
          go('Navigate', true);
        } else if (link?.feedback && indexed.feedback) {
          const entry = indexed.feedback.entries.find((e) => e.id === link.feedbackId);
          const parent = entry?.parentId
            ? indexed.feedback.entries.find((e) => e.id === entry.parentId)
            : undefined;
          const target = parent ?? entry;
          showFeedback(target?.id);
          if (link.feedbackId && !target)
            setError(t('This mark is unavailable. Check the original file.'));
          else if (target?.pdf) setPageTarget({ ...target.pdf, id: target.id });
          else if (target?.word?.part === 'word/document.xml') {
            const piece = wordParagraph(indexed.pieces, target.word.paragraph);
            if (piece && (indexed.quickReview || file.reviewOnly))
              setTextTarget({ key: piece.key, comment: target.id });
            else if (piece && !compact.matches)
              pendingLocation.current = { piece, comment: target.id };
          }
        }
        const last = file.versions[0];
        if (last?.kind === 'draft') priorDraft.current = last.id;
        if (last && last.kind !== 'original' && last.checksum !== file.base) setResume(last);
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
    manual ||
      dirty ||
      noteDirty ||
      pendingReply ||
      (busy && !!doc) ||
      !!requestId ||
      !!proposal ||
      !!slides,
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
    if (!dirty) return { bytes: file.bytes, pieces: file.pieces, feedback: file.feedback };
    if (!editor.current) throw new Error('Editor unavailable');
    const bytes = await editor.current.save();
    const indexed = await processFile(
      { name: file.name, bytes, previous: file.bytes },
      abort.current?.signal,
    );
    return { bytes: indexed.bytes ?? bytes, pieces: indexed.pieces, feedback: indexed.feedback };
  }
  // Keep the editor mounted on a manual save, so undo, cursor and scroll position survive.
  async function save(auto: boolean, afterSave?: (pieces: Piece[]) => void) {
    if (paused || !doc || readOnly || manual || proposal || slides || reply || (!dirty && auto))
      return;
    if (saving.current || request.current) {
      if (auto) schedule();
      return;
    }
    await run(async (fresh) => {
      const { bytes, pieces, feedback } = await serialize(doc);
      fresh();
      const versions = await call<OfficeVersion[]>('checkpoint', bytes, auto ? 'draft' : 'manual');
      setDoc({ ...doc, bytes, pieces, feedback, versions, checksum: versions[0].checksum });
      fresh();
      setDirty(false);
      setResume(undefined);
      setStatus(t(auto ? 'Draft saved' : 'Version saved'));
      afterSave?.(pieces);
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
    setReading(false);
    setDirty(true);
    setUndo(undefined);
    setResume(undefined);
    resetScope();
    cancel();
    schedule();
  }
  // Keep the layout engine mounted and inert behind the reader. It retains
  // its undo history and scroll position. Only use a verified text index.
  readerRef.current = (paragraph) => {
    if (!doc || paused || busy || reviewing || textMode || fallback) return;
    const enter = (pieces: Piece[]) => {
      const target = pieces.find((p) => p.at.kind === 'docx' && p.at.paragraph === paragraph);
      setTextTarget(target ? { key: target.key } : undefined);
      setReading(true);
      if (narrow) setDrawer(false);
    };
    if (dirty) {
      if (saving.current) return report(new Error('Save changes before selecting'));
      clearTimeout(timer.current);
      void save(true, enter);
    } else enter(doc.pieces);
  };
  function exitReader(piece?: Piece) {
    setReading(false);
    if (!piece) return;
    const comment = piece.key === textTarget?.key ? textTarget.comment : undefined;
    if (!editor.current) {
      pendingLocation.current = { piece, comment };
      return;
    }
    const stamp = generation.current;
    requestAnimationFrame(() => {
      if (active.current && stamp === generation.current) void reveal(piece, comment);
    });
  }
  const surface = useMemo(() => {
    if (!doc || textMode) return null;
    const View = editors[format],
      stamp = doc.generation;
    const fail = () => {
      if (stamp === generation.current) {
        const target = pendingLocation.current?.piece;
        if (target) setTextTarget({ key: target.key });
        pendingLocation.current = undefined;
        locateSequence.current++;
        setLocating(false);
        editor.current = undefined;
        setFallback(true);
        setReading(false);
        setAvailable(false);
        go('Navigate');
      }
    };
    return (
      <CanvasBoundary key={stamp} fail={fail}>
        <Suspense fallback={<LoaderCircle className="spin" />}>
          <View
            bytes={doc.loaded}
            showFeedback={showFeedback}
            readText={(paragraph) => {
              if (stamp === generation.current) readerRef.current(paragraph);
            }}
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
  }, [doc?.generation, format, zh, textMode]);

  function installScope(change: ScopeChange, after?: (next: Slice[]) => void) {
    if (change.base !== scope) return report(new Error('Review scope changed'));
    setScope(change.next);
    setStatus(t('Selection updated'));
    after?.(change.next);
  }
  function add(incoming: Slice[], focus = false, after?: (next: Slice[]) => void) {
    if (manual || proposal || slides || reply || request.current)
      return report(new Error('Finish the current review first'));
    let change: ScopeChange;
    try {
      change = prepareScope(scope, incoming);
    } catch (error) {
      return report(error);
    }
    setError('');
    if (change.conflicts.length) {
      setPendingScope({ ...change, after });
      go('Review');
      return change.next;
    }
    setPendingScope(undefined);
    installScope(change, after);
    if (focus) go('Review');
    return change.next;
  }
  function undoChange(piece: Piece, previous: string) {
    if (dirty || reviewing || !doc) return;
    const selected = select(piece);
    add([selected], true, (next) => {
      const id = next.findIndex((p) => p.key === piece.key) + 1;
      setProposal({
        manual: true,
        selected: [id],
        answer: {
          summary: t('Preview undo for this change'),
          sources: [],
          changes: [
            {
              id,
              before: selected.text,
              after: previous,
              reason: t('Restore this passage from the compared version.'),
              sources: [],
            },
          ],
        },
      });
    });
  }
  async function capture(editable: boolean, asSlide = false) {
    if (!doc || !editor.current) return report(new Error('Editor unavailable'));
    if (dirty) return report(new Error('Save changes before selecting'));
    try {
      const stamp = editing.current;
      const selection = await editor.current.capture(doc.pieces);
      if (stamp !== editing.current) throw new Error('Review scope changed');
      const selected = selection.map((s) => ({ ...s, editable: editable && s.editable }));
      if (asSlide) {
        const range =
          !scope.length &&
          format === 'xlsx' &&
          !doc.reviewOnly &&
          selectedRange(doc.name, selected, doc.pieces);
        if (selected.some((s) => s.incompleteRange))
          throw new Error(
            'The range includes blank or hidden cells. Select only visible, filled cells or paste values.',
          );
        if (!range)
          throw new Error(
            'Select a rectangle with headers on one sheet. Use 2–24 columns and up to 80 populated cells.',
          );
        add(selected, true, () => {
          setSavedDeck(undefined);
          setDeck({ ...initialView, groupRange: true });
          setSlides([rangeSlide(range)]);
        });
        return;
      }
      add(selected, true);
    } catch (e) {
      report(e);
    }
  }
  function enterEditor(entry?: FeedbackEntry) {
    if (!doc?.quickReview || !doc.indexed || busy || reviewing || doc.reviewOnly) return;
    const target = entry?.word
      ? entry.word.part === 'word/document.xml'
        ? wordParagraph(doc.pieces, entry.word.paragraph)
        : undefined
      : doc.pieces.find((p) => p.key === textTarget?.key);
    if (target)
      pendingLocation.current = { piece: target, comment: entry?.id ?? textTarget?.comment };
    setDoc({ ...doc, quickReview: false });
    if (entry) setJump({ id: entry.id });
    if (narrow) setDrawer(false);
  }
  useEffect(() => {
    const pending = pendingLocation.current;
    if (!available || !pending || !editor.current) return;
    pendingLocation.current = undefined;
    void reveal(pending.piece, pending.comment);
  }, [available]);
  async function reveal(piece: Piece, comment?: string) {
    if (!editor.current) return;
    const n = ++locateSequence.current;
    if (narrow) setDrawer(false);
    const timer = window.setTimeout(() => {
      if (active.current && n === locateSequence.current) setLocating(true);
    }, 240);
    try {
      const picture = doc ? leadingPicture(doc.pieces, piece) : undefined;
      await editor.current.reveal(piece, comment, picture);
    } catch (e) {
      if (active.current && n === locateSequence.current) report(e);
    } finally {
      clearTimeout(timer);
      if (active.current && n === locateSequence.current) setLocating(false);
    }
  }
  async function locate(piece: Piece | Slice, comment?: string) {
    if ('external' in piece && piece.pdfPage && (pdf || piece.external === companion?.base)) {
      setPageTarget({ page: piece.pdfPage, id: piece.feedbackId });
      if (narrow) setDrawer(false);
      return;
    }
    if ('external' in piece && piece.external) {
      if (piece.comparison) {
        if (dirty || piece.external !== doc?.checksum)
          return report(new Error('Review scope changed'));
        setComparison(piece.comparison.version);
        go('Versions', false, piece.key);
        return;
      }
      if (piece.feedback) {
        setJump({
          id: piece.feedbackId,
          external: piece.feedbackOrigin ? piece.external : undefined,
          origin: piece.feedbackOrigin,
          pdfPage: piece.pdfPage,
        });
        go('Feedback');
      }
      return;
    }
    if (reading || doc?.reviewOnly || doc?.quickReview || fallback) {
      setCompanion(undefined);
      setTextTarget({ key: piece.key, comment });
      if (narrow) setDrawer(false);
      return;
    }
    if (pdf) {
      setPageTarget({ page: Number(piece.key.split('-')[0]) + 1 });
      if (narrow) setDrawer(false);
      return;
    }
    setCompanion(undefined);
    const target = doc?.pieces.find((p) => p.key === piece.key);
    if (!target || dirty) return report(new Error('Cannot locate selection'));
    if (!editor.current) {
      pendingLocation.current = { piece: target, comment };
      if (narrow) setDrawer(false);
      setLocating(true);
      return;
    }
    await reveal(target, comment);
  }
  function previewPdf(file?: PdfReference, e?: { pdf?: FeedbackEntry['pdf']; id?: string }) {
    setCompanion(file);
    setPageTarget(e?.pdf ? { ...e.pdf, id: e.id } : undefined);
    if (file && narrow) setDrawer(false);
  }
  function locateFeedback(e: FeedbackEntry, piece?: Piece) {
    if (pdf && e.pdf) {
      setPageTarget({ ...e.pdf, id: e.id });
      if (narrow) setDrawer(false);
    } else if (piece) void locate(piece, e.pdf ? undefined : e.id);
  }
  function takeToChat(instruction: string) {
    if (!doc || dirty || reviewing || paused || !evidence.length) return;
    if (noteDirty) return report(new Error('Save the project note before going to chat.'));
    void run(async (fresh) => {
      const assets = await invoke<Asset[]>('excerpt', {
        workspaceId: workspace?.id,
        attached,
        passages: reviewPassages({ format, passages: evidence }),
        language: zh ? 'zh' : 'en',
      });
      fresh();
      onChat(assets, instruction.trim());
    });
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
        ...(defense
          ? { passages: evidence.map((p) => ({ ...p, editable: false })) }
          : writingScope(scope, proposal?.answer.changes)),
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
        setSlides(defensePlan(result, evidence.length));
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
  function fromPaper(item: PaperObject) {
    if (!doc || dirty || reviewing || paused || textMode || format !== 'docx') return;
    const caption = { ...select(item.caption), editable: false };
    if (scope.some((s) => s.key === caption.key && s.styleOnly))
      return report(
        new Error('Remove the voice sample selection before using this caption as a source.'),
      );
    void run(async (fresh) => {
      const draft = await paperSlide(doc, item, (task) => processFile(task, abort.current?.signal));
      fresh();
      add([caption], true, (next) => {
        const id = evidenceOnly(next).findIndex((s) => s.key === caption.key) + 1;
        if (!id) return report(new Error('Review scope changed'));
        setSavedDeck(undefined);
        setDeck(initialView);
        setSlides([{ ...draft, sources: [id] }]);
      });
    });
  }
  function createSlides() {
    if (!slides || !doc || proofs.some((p) => p.problem)) return;
    const design = deck.design;
    void run(async (fresh) => {
      const plan = defensePlan(
        slides.map((s) => cleanSlide(s, zh)),
        deckSources.length,
      );
      const labels = deckSources.map((s) =>
        s.external ? s.label : doc.name.slice(-150) + ' · ' + s.label,
      );
      const pictures = slides.flatMap(({ picture }, index) =>
        picture
          ? [
              {
                index,
                alt: picture.alt,
                data: picture.data,
                type: picture.type,
                source: picture.origin ? wordSource(doc.name, picture.origin) : undefined,
              },
            ]
          : [],
      );
      const asset = await invoke<Pick<Asset, 'id' | 'name'>>('defense', {
        slides: plan,
        labels,
        design,
        pictures,
        tables: slides.flatMap(({ table }, index) =>
          table ? [placedTable(table, index, zh)] : [],
        ),
      });
      fresh();
      setSlides(undefined);
      setSavedDeck({ asset, slides });
    });
  }
  function showReplyPage() {
    if (!anchorId || !replyPassage || textMode || fallback) return;
    const { piece } = replyPassage;
    if (reply) setReply({ ...reply, layout: true });
    else {
      setComparedThread(undefined);
      setReading(false);
    }
    if (editor.current) void reveal(piece, anchorId);
    else {
      pendingLocation.current = { piece, comment: anchorId };
      if (narrow) setDrawer(false);
    }
  }
  function finishReply(items: WordReply[], author: string) {
    if (
      !reply ||
      !doc ||
      dirty ||
      paused ||
      readOnly ||
      format !== 'docx' ||
      !items.length ||
      indexing
    )
      return;
    const active = items.some((item) => item.commentId === reply.id)
      ? reply.id
      : items[items.length - 1].commentId;
    void run(async (fresh) => {
      const result = await processFile(
        {
          name: doc.name,
          bytes: doc.bytes,
          replies: { author, items },
          preferQuickReview: doc.quickReview,
        },
        abort.current?.signal,
      );
      fresh();
      const bytes = result.bytes!;
      const changes = await progressAfterReplies(
        doc.feedback!,
        result.feedback!,
        items.map((item) => item.commentId),
        doc.base,
      );
      fresh();
      const versions = await call<OfficeVersion[]>('checkpoint', bytes, 'manual', changes);
      fresh();
      setUndo({ ...doc, replyId: active });
      setResume(undefined);
      setReply(undefined);
      load({ ...doc, bytes, versions }, result, !!doc.quickReview, versions[0].checksum);
      const entry = result.feedback?.entries.find((e) => e.id === active);
      const piece = entry?.word && wordParagraph(result.pieces, entry.word.paragraph);
      if (reading) setReading(true);
      if (piece) {
        if (reading || doc.quickReview) setTextTarget({ key: piece.key, comment: active });
        else pendingLocation.current = { piece, comment: active };
      }
      setStatus(
        t('Replies added to the working copy · {{count}}. Use Save a copy to share.', {
          count: items.length,
        }),
      );
      setJump({ id: active, showReplies: true });
      go('Feedback');
    });
  }
  function apply(tracked: boolean) {
    if (!doc || !proposal || dirty || readOnly) return;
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
      setCompanion(undefined);
      load({ ...doc, bytes, versions }, result, !!doc.quickReview, versions[0].checksum);
      if (reading) {
        setReading(true);
        setTextTarget({
          key: edits[0].selection.key,
          changed: { offset: edits[0].selection.offset, text: edits[0].replacement },
        });
      }
      setStatus(t('Verified and applied'));
      // Return to the cited note, leaving its checklist decision to the reader.
      const note =
        scope.find((item) => item.feedbackId && item.reviewAnchor === edits[0]?.selection.key) ??
        scope.find((item) => item.feedbackId && !item.reviewAnchor && !item.image);
      if (note) {
        const piece = result.pieces.find((p) => p.key === edits[0]?.selection.key);
        if (piece?.at.kind === 'docx') {
          const comment = note.feedbackOrigin ? undefined : note.feedbackId;
          if (reading || doc.quickReview) setTextTarget({ key: piece.key, comment });
          else pendingLocation.current = { piece, comment };
        }
        setJump({
          id: note.feedbackId,
          external: note.feedbackOrigin ? note.external : undefined,
          origin: note.feedbackOrigin,
        });
        go('Feedback');
      } else go('Review');
    });
  }

  function restore(version?: OfficeVersion) {
    if (!doc || dirty || (!version && !undo)) return;
    void run(async (fresh) => {
      const bytes = version
        ? await invoke<Uint8Array>('history', { version: version.id })
        : undo!.bytes;
      const indexed = await processFile({ name: doc.name, bytes }, abort.current?.signal);
      fresh();
      const versions = await call<OfficeVersion[]>('checkpoint', bytes, 'restore');
      fresh();
      const replyId = !version ? undo?.replyId : undefined;
      setUndo(replyId ? { ...doc, replyId } : doc);
      setResume(undefined);
      load({ ...doc, bytes, versions }, indexed, !!doc.quickReview, versions[0].checksum);
      setStatus(t('Restored to working copy'));
      if (replyId && indexed.feedback) {
        setJump({ id: replyId, showReplies: true });
        if (reading) setReading(true);
        go('Feedback');
      } else go('Review');
    });
  }
  function reopen(recover = false) {
    if (dirty || manual || proposal || slides || reply) return;
    void run(async (fresh) => {
      const file = await invoke<OfficeFile>(recover ? 'recover' : 'open');
      const result = await processFile(
        { ...file, preferQuickReview: !recover },
        abort.current?.signal,
      );
      fresh();
      probeSequence.current++;
      const previous = file.versions[0];
      if (previous?.kind === 'draft') priorDraft.current = previous.id;
      setResume(
        !recover && previous?.kind !== 'original' && previous?.checksum !== file.base
          ? previous
          : undefined,
      );
      setUndo(undefined);
      setIssue(file.issue);
      load(file, result, false, recover ? previous?.checksum : file.base);
      if (recover) setStatus(t('Restored to working copy'));
      go(
        file.reviewOnly || result.quickReview || result.feedback?.format === 'pdf'
          ? 'Feedback'
          : 'Review',
      );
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
      setScope((list) => list.filter((p) => p.comparison?.version !== 'base'));
      setStatus(t('Project file updated'));
    });
  }
  function dismiss() {
    if (
      (manual || dirty || noteDirty || pendingReply || proposal || requestId || slides) &&
      !window.confirm(t('Close and discard unsaved edits, notes and pending suggestions?'))
    )
      return;
    cancel();
    close();
  }
  const locked = paused || busy || autosaving || manual || !!requestId || !!slides || !!reply;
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
        <button
          disabled={busy && !!doc}
          onClick={companion ? () => previewPdf() : dismiss}
          title={t(companion ? 'Back to Word' : 'Back')}
          aria-label={t(companion ? 'Back to Word' : 'Back')}
        >
          <ChevronLeft size={18} />
        </button>
        {doc && <Icon size={19} className={'os-' + (companion ? 'pdf' : format)} />}
        <b title={companion?.name ?? doc?.name}>
          {companion?.name || doc?.name || t('Office editor')}
        </b>
        <small role="status" data-dirty={dirty} title={dirty ? t('Unsaved changes') : undefined}>
          {showingDeck
            ? t('Slide preview')
            : locating
              ? t('Locating passage…')
              : doc?.quickReview && !companion
                ? t('Feedback preview')
                : readOnly || companion
                  ? t('Read only')
                  : dirty
                    ? t('Unsaved changes')
                    : quietStatus
                      ? status
                      : t('Working copy')}
        </small>
        {(busy || autosaving || indexing || (locating && !showingDeck)) && (
          <LoaderCircle size={15} className="spin" />
        )}
        <span className="os-space" />
        {doc && (
          <>
            {marks > 0 && (
              <button
                className="os-mark-count"
                disabled={paused}
                onClick={() => go('Feedback')}
                title={t('Review marks')}
                aria-label={t('Review marks')}
              >
                <MessageSquareText size={16} />
                {marks > 99 ? '99+' : marks}
              </button>
            )}
            {doc.quickReview && !companion && !fallback && (
              <button
                className="os-primary"
                disabled={locked || reviewing || indexing}
                title={t('Open editor')}
                aria-label={t('Open editor')}
                onClick={() => enterEditor()}
              >
                <PencilLine size={15} />
                <span>{t('Open editor')}</span>
              </button>
            )}
            {!readOnly && !companion && !indexing && !(doc.quickReview && fallback) && (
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
                          t(
                            dirty
                              ? 'Copy exported. Local edits are still pending.'
                              : 'Copy exported',
                          ),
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
              </>
            )}
            <button
              ref={toggle}
              onClick={() => {
                if (!visible && reply?.layout) setReply({ ...reply, layout: false });
                show(!visible);
              }}
              aria-expanded={visible}
              title={t(!visible && reply ? 'Continue reply' : 'Toggle sidebar')}
              aria-label={t(!visible && reply ? 'Continue reply' : 'Toggle sidebar')}
            >
              <PanelRight size={17} />
              {(narrow || (!visible && reply)) && (
                <span>{t(!visible && reply ? 'Continue reply' : tab)}</span>
              )}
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
      {!paused && savedDeck && (
        <div className="os-message">
          <Presentation size={15} />
          <span role="status">
            {t('Presentation saved · {{file}}', { file: savedDeck.asset.name })}
          </span>
          <button
            disabled={locked || dirty || !!proposal}
            onClick={() => {
              setSlides(savedDeck.slides);
              setSavedDeck(undefined);
              go('Review');
            }}
          >
            {t('Keep editing draft')}
          </button>
          <button
            disabled={locked || dirty || noteDirty || !!proposal}
            onClick={() => openDeck(savedDeck.asset.id)}
          >
            {t('Open presentation')}
          </button>
          <button onClick={() => setSavedDeck(undefined)} aria-label={t('Dismiss')}>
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
      <div className="os-layout" inert={paused} data-proof={showingDeck} data-context={sideBySide}>
        <div className="os-desk">
          <div
            className="os-canvas"
            inert={
              busy ||
              showingDeck ||
              (reviewing && !textMode && !companion && !readerVisible && !fallback)
            }
            onPointerDownCapture={() => {
              if (narrow && visible && !sideBySide) setDrawer(false);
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
            ) : pdf && doc.feedback && !fallback ? (
              <CanvasBoundary fail={() => setFallback(true)}>
                <Suspense fallback={<LoaderCircle className="spin" />}>
                  <PdfView
                    name={doc.name}
                    base={doc.base}
                    bytes={doc.bytes}
                    feedback={doc.feedback}
                    pieces={doc.pieces}
                    target={pageTarget}
                    showFeedback={(e) => {
                      setPageTarget({ ...e.pdf!, id: e.id });
                      showFeedback(e.id);
                    }}
                    add={add}
                    report={report}
                    disabled={locked || !!proposal}
                  />
                </Suspense>
              </CanvasBoundary>
            ) : fallback || doc.reviewOnly || doc.quickReview ? (
              <TextView
                pieces={doc.pieces}
                target={replyPassage?.target ?? textTarget}
                restricted={doc.reviewOnly}
                quick={doc.quickReview}
              />
            ) : (
              <>
                <div className="os-editor-layer" inert={!!companion || readerVisible}>
                  {surface}
                </div>
                {readerVisible && (
                  <div className="os-reader-layer" inert={!!companion}>
                    <WordReader
                      key={followReply ? 'mark' : 'read'}
                      following={followReply}
                      paper={doc.bytes}
                      size={readingSize}
                      setSize={setReadingSize}
                      pieces={doc.pieces}
                      target={replyPassage?.target ?? textTarget}
                      exit={followReply ? showReplyPage : exitReader}
                      add={add}
                      report={report}
                      disabled={locked || !!proposal || !!companion || followReply}
                    />
                  </div>
                )}
              </>
            )}
            {companion && (
              <div className="os-pdf-overlay">
                <CanvasBoundary
                  key={companion.base}
                  fail={() => {
                    previewPdf();
                    report(new Error('Invalid PDF'));
                  }}
                >
                  <Suspense fallback={<LoaderCircle className="spin" />}>
                    <PdfView
                      {...companion}
                      target={pageTarget}
                      showFeedback={(e) => {
                        setPageTarget({ ...e.pdf!, id: e.id });
                        setJump({ id: e.id, external: companion.base });
                        go('Feedback');
                      }}
                      back={() => previewPdf()}
                      add={add}
                      report={report}
                      disabled={locked || !!proposal}
                    />
                  </Suspense>
                </CanvasBoundary>
              </div>
            )}
          </div>
          {showingDeck && slides && (
            <div className="os-stage-wrap" inert={busy}>
              <SlideStage
                page={slides[pageIndex]}
                index={pageIndex}
                total={slides.length}
                proof={proofs[pageIndex]}
                move={(index) => viewPage({ index })}
                updateTable={(table) =>
                  setSlides((draft) =>
                    draft?.map((slide, n) =>
                      n === pageIndex && slide.table?.data === table.data
                        ? { ...slide, table }
                        : slide,
                    ),
                  )
                }
                edit={() => {
                  show(true);
                  requestAnimationFrame(() => {
                    const table =
                      rail.current?.querySelector<HTMLDetailsElement>('.os-table-choice');
                    if (
                      table &&
                      slides[pageIndex].table &&
                      !proofs[pageIndex].plan &&
                      slides[pageIndex].title.trim()
                    ) {
                      table.open = true;
                      const cell =
                        table.querySelector<HTMLElement>('[data-problem="true"]') ??
                        table.querySelector<HTMLElement>('.os-grid-scroll');
                      if (cell) {
                        cell.focus({ preventScroll: true });
                        cell.scrollIntoView({ block: 'center', inline: 'center' });
                        return;
                      }
                    }
                    rail.current
                      ?.querySelector<HTMLTextAreaElement>('.os-slide-edit textarea')
                      ?.focus();
                  });
                }}
              />
            </div>
          )}
        </div>
        {doc && (
          <aside ref={rail} hidden={!visible} className="os-rail">
            <nav data-feedback={!!doc.feedback}>
              {tabs
                .filter(
                  (key) =>
                    (key !== 'Feedback' || doc.feedback) && (key !== 'Versions' || !readOnly),
                )
                .map((key) => (
                  <button
                    key={key}
                    data-on={key === tab}
                    disabled={!!reply && key !== 'Feedback'}
                    onClick={() => go(key)}
                  >
                    {t(key)}
                    {key === 'Review' && scope.length ? ' ' + scope.length : ''}
                  </button>
                ))}
            </nav>
            <div className="os-scrollpane" inert={busy} ref={scrollpane}>
              {dirty && (tab === 'Navigate' || tab === 'Versions' || tab === 'Feedback') && (
                <div className="os-info">
                  {t('Save changes before selecting')}{' '}
                  <button disabled={locked} onClick={() => void save(false)}>
                    {t('Save version')}
                  </button>
                </div>
              )}
              <div hidden={tab !== 'Review'} className="os-pane">
                {!textMode && !available && !fallback && <small>{t('Loading editor…')}</small>}
                {slides ? (
                  <DefensePanel
                    connect={connect}
                    slides={slides}
                    documentName={doc.name}
                    paper={format === 'docx' && !doc.reviewOnly ? doc.bytes : undefined}
                    scope={deckSources}
                    range={sheetRange}
                    model={state.settings.provider.model}
                    update={setSlides}
                    narrow={narrow}
                    proofs={proofs}
                    view={deck}
                    viewPage={viewPage}
                    pending={!!requestId}
                    ask={(text) => ask(text, true)}
                    cancel={cancel}
                    create={createSlides}
                  />
                ) : (
                  <Review
                    choice={
                      choice && (
                        <ScopeChoice
                          change={choice}
                          pieces={doc.pieces}
                          decide={(accept) => {
                            setPendingScope(undefined);
                            if (accept) installScope(choice, choice.after);
                          }}
                        />
                      )
                    }
                    connect={connect}
                    configure={configure}
                    vision={state.settings.provider.vision}
                    available={available && !companion}
                    reviewOnly={doc.reviewOnly || doc.quickReview}
                    reading={reading}
                    dirty={dirty}
                    previews={previews}
                    key={doc.generation}
                    setManual={setManual}
                    sample={(id) => setScope((items) => markSample(items, id))}
                    defense={() => {
                      setSavedDeck(undefined);
                      setDeck(initialView);
                      setSlides([]);
                    }}
                    takeToChat={takeToChat}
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
              {reply && doc.feedback && (
                <ReplyPane
                  file={doc.feedback}
                  draft={reply}
                  visible={visible}
                  context={
                    reply.layout && replyPassage
                      ? () => setReply({ ...reply, layout: false })
                      : undefined
                  }
                  update={setReply}
                  hasSelection={!!scope.length}
                  locate={(e) =>
                    replyPassage && !textMode && !fallback
                      ? showReplyPage()
                      : locateFeedback(
                          e,
                          e.word ? wordParagraph(doc.pieces, e.word.paragraph) : undefined,
                        )
                  }
                  finish={finishReply}
                  back={() => {
                    setReply(undefined);
                    setJump({ id: reply.id });
                    go('Feedback');
                  }}
                />
              )}
              {openedFeedback && doc.feedback && (
                <div hidden={tab !== 'Feedback' || dirty || !!reply} className="os-pane">
                  <FeedbackPanel
                    reply={
                      choice || readOnly || format !== 'docx' || !!companion
                        ? undefined
                        : (e) => {
                            if (locked || reviewing || dirty || indexing) return;
                            setError('');
                            setReply({ id: e.id, pending: false });
                          }
                    }
                    state={state}
                    sessionId={sessionId}
                    workspaceId={workspace?.id}
                    current={{
                      source,
                      name: doc.name,
                      base: doc.base,
                      feedback: doc.feedback,
                      reviewOnly: doc.reviewOnly,
                    }}
                    pieces={doc.pieces}
                    active={!reply && tab === 'Feedback' && visible && !dirty && !paused}
                    disabled={locked || !!proposal || dirty}
                    jump={jump}
                    enterEditor={doc.quickReview && doc.indexed ? enterEditor : undefined}
                    indexing={indexing}
                    previewing={!!companion}
                    locate={locateFeedback}
                    preview={previewPdf}
                    add={add}
                    report={report}
                  />
                </div>
              )}
              {!dirty && tab === 'Navigate' && (
                <div className="os-pane">
                  <Navigator
                    fromPaper={locked || textMode || reviewing || choice ? undefined : fromPaper}
                    checks={openChecks}
                    file={doc}
                    feedback={() => {
                      setJump({});
                      go('Feedback');
                    }}
                    pieces={doc.pieces}
                    format={format}
                    add={add}
                    locate={locate}
                    selected={scope}
                  />
                </div>
              )}
              {!dirty && !paused && tab === 'Versions' && comparison && (
                <div className="os-pane">
                  <VersionCompare
                    key={typeof comparison === 'string' ? comparison : comparison.id}
                    current={doc}
                    version={comparison}
                    focusKey={focusChange}
                    previewThread={(id) => setComparedThread(id ? { id } : undefined)}
                    autoPreview={narrow && visible && !busy}
                    thread={inspecting?.id}
                    selected={scope}
                    toggle={(key, reference) => {
                      if (reference) add([reference]);
                      else if (scope.some((s) => s.key === key))
                        setScope((list) => list.filter((s) => s.key !== key));
                      else
                        report(
                          new Error('This change is too large to quote as a single reference.'),
                        );
                    }}
                    close={() => {
                      setFocusChange(undefined);
                      setComparison(undefined);
                    }}
                    fetchPrevious={async () => {
                      if (comparison === 'origin')
                        return invoke<Pick<OfficeFile, 'name' | 'bytes'>>('origin');
                      if (comparison === 'base') {
                        const opened = await invoke<OfficeFile>('reference');
                        if (opened.base !== doc.base)
                          throw new Error(
                            'The file on disk has changed. Reopen it before comparing.',
                          );
                        return opened;
                      }
                      return {
                        name: doc.name,
                        bytes: await invoke<Uint8Array>('history', { version: comparison.id }),
                      };
                    }}
                    disabled={locked || reviewing || !!choice || readOnly || indexing}
                    locate={locate}
                    restore={undoChange}
                  />
                </div>
              )}
              {!dirty && tab === 'Versions' && !comparison && (
                <div className="os-pane">
                  {doc.hasOriginal && (
                    <div className="os-block">
                      <strong>{t('Revised copy')}</strong>
                      <small>
                        {t(
                          'Compare with the source on this device. You can review and undo individual changes.',
                        )}
                      </small>
                      <button
                        className="os-primary"
                        disabled={locked}
                        onClick={() => setComparison('origin')}
                      >
                        {t('Compare with original')}
                      </button>
                    </div>
                  )}
                  <div className="os-heading">
                    <History size={16} />
                    {t('Local versions')}
                  </div>
                  <p className="os-info">
                    {t(
                      'Autosave keeps a draft. Save up to ten checkpoints. Export a new file to share your work.',
                    )}
                  </p>
                  {doc.checksum !== doc.base && (
                    <button
                      disabled={locked || issue === 'missing' || issue === 'changed'}
                      onClick={() => setComparison('base')}
                    >
                      {t(
                        'path' in source
                          ? 'Compare with file on disk'
                          : 'Compare with initial file',
                      )}
                    </button>
                  )}
                  {'path' in source && (
                    <button
                      disabled={
                        locked ||
                        !!proposal ||
                        !!issue ||
                        !!resume ||
                        !head ||
                        doc.versions[0]?.kind === 'original' ||
                        doc.versions[0]?.checksum !== doc.checksum ||
                        doc.checksum === doc.base ||
                        doc.versions[0]?.base !== doc.base
                      }
                      onClick={replace}
                    >
                      {t('Replace project file')}
                    </button>
                  )}
                  {doc.versions.map((v) => (
                    <article key={v.id} className="os-block">
                      <strong>
                        {t(actions[v.kind])}
                        {v.checksum === doc.checksum && ' · ' + t('Matches working copy')}
                      </strong>
                      <small>
                        {new Date(v.created).toLocaleString(i18n.language)} ·{' '}
                        {Math.ceil(v.size / 1024)} KB
                      </small>
                      <div className="os-line">
                        {v.checksum !== doc.checksum && (
                          <>
                            <button disabled={locked} onClick={() => setComparison(v)}>
                              {t('Compare changes')}
                            </button>
                            <button disabled={locked || !!proposal} onClick={() => restore(v)}>
                              <ArchiveRestore size={13} />
                              {t('Restore copy')}
                            </button>
                          </>
                        )}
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
                            setScope((list) =>
                              list.filter((p) => typeof p.comparison?.version !== 'object'),
                            );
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
