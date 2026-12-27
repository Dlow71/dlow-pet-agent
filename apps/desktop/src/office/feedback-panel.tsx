import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { replyTarget } from '../../../../packages/contracts/src/word-replies';
import { useTranslation } from 'react-i18next';
import {
  Check,
  ChevronDown,
  Clipboard,
  FilePlus2,
  LoaderCircle,
  LocateFixed,
  MessageSquareText,
  Search,
  X,
} from 'lucide-react';
import type { Asset, HostSnapshot } from '@dlow-pet/contracts';
import {
  feedbackFile,
  feedbackLocation,
  feedbackThreads,
  isRevision,
  type DocumentFeedback,
  type FeedbackEntry,
  type FeedbackThread,
} from '../../../../packages/contracts/src/feedback';
import type {
  ResearchSource as Source,
  SourceCatalog,
  OfficeFile,
} from '../../../../packages/contracts/src/office';
import { command } from '../host';
import {
  feedbackFingerprint,
  feedbackKind,
  feedbackStatus,
  feedbackSlice,
  feedbackText,
  createFeedbackMatcher,
  pendingMatches,
} from './feedback';
import { processFile } from './jobs';
import type { PdfReference } from './pdf-view';
import type { Piece, Slice } from './document';

import { sourceId, sourceInfo } from './source-list';
import { useSourceCatalog } from './use-sources';

const pageLength = 16;
export type FeedbackJump = {
  showReplies?: boolean;
  id?: string;
  external?: string;
  origin?: Source;
  pdfPage?: number;
};
type ReviewFile = Source & {
  base: string;
  reviewOnly?: boolean;
  feedback: DocumentFeedback;
  pdf?: PdfReference;
};
type Props = {
  state: HostSnapshot;
  sessionId: string;
  workspaceId?: string;
  current: ReviewFile;
  pieces: Piece[];
  active: boolean;
  disabled: boolean;
  jump?: FeedbackJump;
  previewing: boolean;
  indexing: boolean;
  enterEditor?: (entry?: FeedbackEntry) => void;
  preview: (file?: PdfReference, target?: { id?: string; pdf?: FeedbackEntry['pdf'] }) => void;
  locate: (entry: FeedbackEntry, piece?: Piece) => void;
  add: (items: Slice[], focus?: boolean) => void;
  reply?: (entry: FeedbackEntry) => void;
  report: (e: unknown) => void;
};

function displayDate(raw?: string) {
  if (!raw) return '';
  const date = /^(?:D:)?(\d{4})-?(\d{2})-?(\d{2})/.exec(raw);
  return date ? date.slice(1).join('-') : raw.slice(0, 30);
}

export function FeedbackPanel({
  current,
  active,
  disabled,
  pieces,
  sessionId,
  workspaceId,
  state,
  jump,
  locate,
  preview,
  previewing,
  enterEditor,
  indexing,
  add,
  reply,
  report,
}: Props) {
  const { t } = useTranslation();
  const [external, setExternal] = useState<ReviewFile>();
  const file = external ?? current;
  const { feedback } = file;
  const [browsing, setBrowsing] = useState(false);
  const pickerToggle = useRef<HTMLButtonElement>(null);
  const pickerResults = useRef<HTMLDivElement>(null);
  const pickerSearch = useRef<HTMLInputElement>(null);

  const [choiceCount, setChoiceCount] = useState(80);
  const { files, loading, limited, attachmentsLimited } = useSourceCatalog(
    { sessionId, workspaceId, state, source: current.source, report },
    browsing,
  );
  const choices = useMemo(
    () =>
      browsing ? [...files.values()].filter((item) => feedbackFile.test(item.name)) : undefined,
    [browsing, files],
  );
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState('All');
  const [pageIndex, setPageIndex] = useState(0);
  const lastJump = useRef<FeedbackJump | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [focused, setFocused] = useState('');
  const [copied, setCopied] = useState(false);
  const [done, setDone] = useState<Set<string>>();
  const [receipt, setReceipt] = useState<{
    file: DocumentFeedback;
    base: string;
    marks: Map<string, string>;
  }>();
  const marks =
    receipt?.file === feedback && receipt.base === file.base ? receipt.marks : undefined;
  const abort = useRef<AbortController | undefined>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const selectionKey = JSON.stringify(file.source) + file.base;
  const threads = useMemo(
    () =>
      feedbackThreads(feedback.entries).sort((a, b) => {
        const rank = (e: FeedbackEntry) => (e.resolved ? 2 : isRevision(e.kind) ? 1 : 0);
        return rank(a.entry) - rank(b.entry);
      }),
    [feedback],
  );
  const marked = (e: FeedbackEntry) => !!done?.has(marks?.get(e.id) ?? '');
  const eligible = (e: FeedbackEntry) => !e.resolved && !isRevision(e.kind);
  const total = threads.filter((x) => eligible(x.entry)).length;
  const handled = threads.filter((x) => eligible(x.entry) && marked(x.entry)).length;
  const revisions = threads.filter((x) => isRevision(x.entry.kind)).length;
  const resolved = threads.filter((x) => x.entry.resolved).length;
  const tags = [
    'All',
    'To review',
    'Handled',
    ...(revisions ? ['Revisions'] : []),
    ...(resolved ? ['Resolved in file'] : []),
  ];
  const matching = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return threads.filter((thread) => {
      const { entry: e } = thread;
      if (mode === 'To review' && (!eligible(e) || marked(e))) return false;
      if (mode === 'Handled' && !marked(e)) return false;
      if (mode === 'Revisions' && !isRevision(e.kind)) return false;
      if (mode === 'Resolved in file' && !e.resolved) return false;
      return !needle || feedbackText(thread, t).toLocaleLowerCase().includes(needle);
    });
  }, [threads, t, query, mode, marks, done]);
  const match = useMemo(() => createFeedbackMatcher(pieces, !!external), [pieces, !!external]);
  const pages = Math.ceil(matching.length / pageLength);
  const page = Math.min(Math.max(0, pages - 1), pageIndex);
  const cards = useMemo(
    () =>
      matching.slice(page * pageLength, (page + 1) * pageLength).map((thread) => ({
        ...thread,
        ...match(thread.entry),
      })),
    [matching, page, match],
  );
  const actionable = marks && done && !indexing ? pendingMatches(cards, marked) : [];
  const request = <T,>(action: string, data = {}) =>
    command<T>('office_action', { action, sessionId, source: file.source, ...data });
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    setQuery('');
    setMode('All');
    setPageIndex(0);
    setFocused('');
    setCopied(false);
    setDone(undefined);
  }, [selectionKey]);
  useEffect(() => {
    if (!active || !threads.length || marks) return;
    let live = true;
    void (async () => {
      const next = new Map<string, string>();
      for (let i = 0; i < threads.length && live; i += 32) {
        await Promise.all(
          threads.slice(i, i + 32).map(async (thread) => {
            next.set(thread.entry.id, await feedbackFingerprint(thread, file.base));
          }),
        );
      }
      if (live) setReceipt({ file: feedback, base: file.base, marks: next });
    })().catch((e) => {
      if (live) report(e);
    });
    return () => {
      live = false;
    };
  }, [active, threads, file.base, marks]);
  useEffect(() => {
    if (!active || !threads.length) return;
    let live = true;
    void request<string[]>('feedback_progress')
      .then((keys) => {
        if (live) setDone(new Set(keys));
      })
      .catch((e) => {
        if (live) report(e);
      });
    return () => {
      live = false;
    };
  }, [active, selectionKey, !!threads.length]);
  useEffect(() => {
    if (!jump || jump === lastJump.current || busy || pending) return;
    setBrowsing(false);
    if (!jump.external && external) {
      preview(undefined);
      setExternal(undefined);
      return;
    }
    if (
      jump.external &&
      (jump.external !== external?.base ||
        (jump.origin && external && sourceId(jump.origin.source) !== sourceId(external.source)))
    ) {
      lastJump.current = jump;
      if (jump.origin) void open(jump.origin, jump);
      else report(new Error('Review scope changed'));
      return;
    }
    lastJump.current = jump;
    if (jump.pdfPage && file.pdf) {
      preview(file.pdf, { pdf: { page: jump.pdfPage }, id: jump.id });
      return;
    }
    const matchesJump = (x: FeedbackThread) =>
      x.entry.id === jump.id || x.replies.some((r) => r.id === jump.id);
    const retained = matching.findIndex(matchesJump);
    const i = retained >= 0 ? retained : threads.findIndex(matchesJump);
    if (i < 0) return;
    setPageIndex(Math.floor(i / pageLength));
    if (retained < 0) {
      setMode('All');
      setQuery('');
    }
    setCopied(false);
    setFocused((retained >= 0 ? matching : threads)[i].entry.id);
  }, [jump, selectionKey, busy, pending]);
  useEffect(() => {
    if (!active || !focused) return;
    const frame = requestAnimationFrame(() => {
      const target = Array.from(
        list.current?.querySelectorAll<HTMLElement>('[data-entry]') ?? [],
      ).find((node) => node.dataset.entry === focused);
      const responses =
        jump?.showReplies && jump.id === focused
          ? target?.querySelector<HTMLDetailsElement>('details.os-replies')
          : undefined;
      if (responses) {
        responses.open = true;
        responses.lastElementChild?.scrollIntoView({ block: 'nearest' });
        responses.querySelector('summary')?.focus({ preventScroll: true });
      } else target?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, active, jump, page]);
  function turn(n: number) {
    setPageIndex(n);
    setFocused('');
    list.current?.scrollIntoView({ block: 'start' });
  }
  const pager = pages > 1 && (
    <div className="os-line os-feedback-pages">
      <button disabled={!page} onClick={() => turn(page - 1)}>
        {t('Previous page')}
      </button>
      <small>
        {page + 1} / {pages}
      </small>
      <button disabled={page === pages - 1} onClick={() => turn(page + 1)}>
        {t('Next page')}
      </button>
    </div>
  );

  function controller() {
    abort.current?.abort();
    abort.current = new AbortController();
    return abort.current;
  }
  useEffect(() => {
    if (!active && !busy) setBrowsing(false);
  }, [active, busy]);
  function dismissPicker(e: KeyboardEvent) {
    if (!browsing || e.key !== 'Escape' || e.nativeEvent.isComposing || busy) return;
    e.preventDefault();
    e.stopPropagation();
    setBrowsing(false);
    pickerToggle.current?.focus();
  }
  function moveInPicker(e: KeyboardEvent<HTMLDivElement>) {
    if (busy || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const buttons = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
    );
    const i = buttons.findIndex((b) => b === e.target);
    if (i < 0) return;
    e.preventDefault();
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? buttons.length - 1
          : i + (e.key === 'ArrowDown' ? 1 : -1);
    if (next < 0) pickerSearch.current?.focus();
    else buttons[next]?.focus();
  }
  function browse() {
    setFilter('');
    setChoiceCount(80);
    setBrowsing((prev) => !prev);
  }
  async function open(input?: Source, restore?: FeedbackJump) {
    if (busy) return;
    const control = controller();
    setBusy(true);
    try {
      if (!input) {
        const [asset] = await command<Asset[]>('choose_files', { sessionId, kind: 'feedback' });
        if (!asset || control.signal.aborted) return;
        const catalog = await command<SourceCatalog>('office_action', {
          sessionId,
          workspaceId,
          action: 'source_files',
        });
        if (control.signal.aborted) return;
        input = catalog.assets.find(
          (item) => 'assetId' in item.source && item.source.assetId === asset.id,
        ) ?? { name: asset.name, source: { assetId: asset.id } };
      }
      if (!feedbackFile.test(input.name)) throw new Error('Select a DOCX or PDF for review');
      const loaded = await request<OfficeFile>('reference', { source: input.source });
      if (control.signal.aborted) return;
      if (restore && loaded.base !== restore.external) throw new Error('Review scope changed');
      const result = await processFile(
        { ...loaded, feedbackOnly: !/\.pdf$/i.test(loaded.name) },
        control.signal,
      );
      if (!result.feedback) throw new Error('Invalid Word feedback data');
      if (control.signal.aborted) return;
      preview(undefined);
      if (restore) lastJump.current = undefined;
      setExternal({
        ...input,
        base: loaded.base,
        feedback: result.feedback,
        pdf:
          result.feedback.format === 'pdf'
            ? {
                ...loaded,
                pieces: result.pieces,
                feedback: result.feedback,
                origin: { name: input.name, source: input.source, imported: input.imported },
              }
            : undefined,
      });
      setBrowsing(false);
    } catch (e) {
      if (!control.signal.aborted) report(e);
    } finally {
      if (!control.signal.aborted) setBusy(false);
    }
  }
  async function mark(entry: FeedbackEntry) {
    if (!done || pending || !marks?.get(entry.id)) return;
    setPending(true);
    const mark = marks.get(entry.id)!;
    const updated = new Set(done);
    if (marked(entry)) updated.delete(mark);
    else updated.add(mark);
    setDone(updated);
    try {
      const saved = await request<string[]>('mark_feedback', {
        base: file.base,
        mark: marks.get(entry.id),
        done: !marked(entry),
      });
      setDone(new Set(saved));
      setCopied(false);
    } catch (e) {
      setDone(done);
      report(e);
    } finally {
      setPending(false);
    }
  }
  async function copy() {
    try {
      const text = matching.map((thread, i) => {
        const e = thread.entry;
        const status = marked(e) ? t('Handled') : eligible(e) ? t('To review') : '';
        return [i + 1 + '.', status, feedbackText(thread, t)].filter(Boolean).join(' ');
      });
      await navigator.clipboard.writeText([file.name, ...text].join('\n\n'));
      setCopied(true);
    } catch (e) {
      report(e);
    }
  }
  function review(items: (FeedbackThread & { selection?: Slice })[], withText = false) {
    const scope: Slice[] = [];
    for (const thread of items) {
      const target = withText ? thread.selection : undefined;
      if (target) scope.push(target);
      const ref = feedbackSlice(thread, fileInfo.shortName, file.base, t);
      if (external) {
        ref.key = sourceId(external.source) + '-' + ref.key;
        ref.feedbackOrigin = { name: file.name, source: file.source, imported: file.imported };
        if (target) ref.label += ' → Word ' + target.label;
      }
      ref.reviewAnchor = target?.key;
      scope.push(ref);
    }
    add(scope, true);
  }
  const sources = choices?.filter((c) =>
    c.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const fileInfo = sourceInfo(file, t);
  const canChoose = current.feedback.format === 'docx' && !current.reviewOnly;
  return (
    <>
      <div className="os-heading">
        <MessageSquareText size={16} />
        {t('Review marks')}
        {total > 0 && (
          <small>
            {marks && done ? handled : '…'} / {total} {t('handled locally')}
          </small>
        )}
      </div>
      {canChoose && (
        <>
          <div className="os-line os-feedback-source" onKeyDown={dismissPicker}>
            <button
              disabled={busy || pending}
              ref={pickerToggle}
              aria-expanded={!!choices}
              onClick={() => void browse()}
              title={external ? file.name + ' · ' + fileInfo.byline : file.name}
            >
              <span>{external ? external.name : t('Comments from this document')}</span>
              <ChevronDown size={13} />
            </button>
            {external && (
              <button
                onClick={() => {
                  preview(undefined);
                  setBrowsing(false);
                  setExternal(undefined);
                }}
                disabled={busy || pending}
                aria-label={t('Return to this document')}
                title={t('Return to this document')}
              >
                <X size={14} />
              </button>
            )}
          </div>
          {external && fileInfo.identity && (
            <small className="os-feedback-version">{fileInfo.byline}</small>
          )}
          {external?.pdf && (
            <button
              className="os-link"
              disabled={disabled}
              onClick={() => preview(previewing ? undefined : external.pdf)}
            >
              {t(previewing ? 'Back to Word' : 'View annotated PDF')} ↗
            </button>
          )}
          {choices && (
            <div className="os-feedback-picker" onKeyDown={dismissPicker}>
              <button disabled={busy} onClick={() => void open()}>
                <FilePlus2 size={14} />
                {t('Import annotated Word or PDF')}
              </button>
              {loading && <small role="status">{t('Loading…')}</small>}
              {attachmentsLimited && (
                <small>{t('Only the latest 2,000 documents in this chat are listed.')}</small>
              )}
              {limited && <small>{t('Folder list truncated')}</small>}
              {!!choices.length && (
                <>
                  <div className="os-search">
                    <Search size={14} />
                    <input
                      ref={pickerSearch}
                      value={filter}
                      placeholder={t('Find a file')}
                      aria-label={t('Find a file')}
                      onKeyDown={(e) => {
                        if (busy || e.nativeEvent.isComposing) return;
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          pickerResults.current
                            ?.querySelector<HTMLButtonElement>('.os-link')
                            ?.focus();
                        } else if (e.key === 'Enter' && sources?.length === 1 && !loading) {
                          e.preventDefault();
                          void open(sources[0]);
                        }
                      }}
                      onChange={(e) => {
                        pickerResults.current?.scrollTo(0, 0);
                        setFilter(e.target.value);
                        setChoiceCount(80);
                      }}
                    />
                  </div>
                  <div className="os-scroll" ref={pickerResults} onKeyDown={moveInPicker}>
                    {sources?.slice(0, choiceCount).map((f) => {
                      const { origin, identity, details } = sourceInfo(f, t);
                      return (
                        <button
                          className="os-link"
                          disabled={busy}
                          key={sourceId(f.source)}
                          onClick={() => void open(f)}
                        >
                          <span>{f.name}</span>
                          <small>
                            {identity && <strong>{identity}</strong>}
                            <span>{origin}</span>
                            {details && <span>{details}</span>}
                          </small>
                        </button>
                      );
                    })}
                    {!sources?.length && <small>{t('No matches')}</small>}
                    {!!sources && sources.length > choiceCount && (
                      <button onClick={() => setChoiceCount((n) => n + 80)}>
                        {t('Show more')}
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
          {busy && (
            <div className="os-line">
              <LoaderCircle className="spin" size={14} />
              {t('Reading file…')}
            </div>
          )}
        </>
      )}
      {indexing && <small role="status">{t('Checking which passages can be edited…')}</small>}
      {feedback.partial && (
        <p className="os-warning">
          {t('Some marks or excerpts could not be read completely. Check the source.')}{' '}
          {feedback.failedPages?.join(', ')}
        </p>
      )}
      {!!feedback.imagePages?.length && (
        <p className="os-info">
          {t('Pages without readable text')} · {feedback.imagePages.slice(0, 12).join(', ')}
          {feedback.imagePages.length > 12 ? '…' : ''}
        </p>
      )}
      {!!feedback.hidden && (
        <small>
          {t('Hidden annotations excluded')} · {feedback.hidden}
        </small>
      )}
      {!threads.length ? (
        <div className="os-empty">
          <p>{t('No readable review marks found.')}</p>
          <small>
            {t(
              current.reviewOnly
                ? 'This Word document is restricted to read-only review'
                : canChoose
                  ? 'You can compare your draft with a marked Word or PDF returned by your reviewer.'
                  : 'Marks printed into the page or scanned as an image have no separate annotation text.',
            )}
          </small>
          {canChoose && (
            <button className="os-link" disabled={busy} onClick={() => void browse()}>
              {t('Choose a feedback file')} ↗
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="os-search">
            <Search size={14} />
            <input
              value={query}
              aria-label={t('Find text or reviewer')}
              placeholder={t('Find text or reviewer')}
              onChange={(e) => {
                setQuery(e.target.value);
                setPageIndex(0);
                setCopied(false);
              }}
            />
          </div>
          <div className="os-line os-feedback-filters">
            {tags.map((tag) => (
              <button
                data-on={mode === tag}
                key={tag}
                onClick={() => {
                  setMode(tag);
                  setPageIndex(0);
                  setCopied(false);
                }}
              >
                {t(tag)}
              </button>
            ))}
          </div>
          <div className="os-line">
            <small>
              {matching.length} {t('threads and marks')}
            </small>
            <button
              className="os-link"
              onClick={() => void copy()}
              disabled={!matching.length || !done || !marks}
            >
              {copied ? <Check size={13} /> : <Clipboard size={13} />}
              {t(copied ? 'Copied' : 'Copy checklist')}
            </button>
          </div>
          {pager}
          <div className="os-feedback-list" ref={list}>
            {cards.map(({ entry: e, replies, piece, selection }) => {
              const selected = marked(e),
                location = feedbackLocation(e);
              const canLocate = !!piece || !!e.pdf;
              const show = () => {
                setFocused(e.id);
                if (external?.pdf) preview(external.pdf, e);
                else if (external && piece) {
                  preview(undefined);
                  locate({ ...e, id: '' }, piece);
                } else locate(e, piece);
              };
              return (
                <article
                  key={e.id}
                  className="os-block os-mark"
                  data-entry={e.id}
                  data-chosen={focused === e.id}
                  data-handled={selected}
                >
                  <div className="os-line">
                    <strong>{feedbackKind(e, t)}</strong>
                    {canLocate ? (
                      <button className="os-link" disabled={disabled} onClick={show}>
                        <LocateFixed size={13} />
                        {external && !e.pdf ? piece?.label : location}
                      </button>
                    ) : (
                      location && <small>{location}</small>
                    )}
                    {external?.pdf && piece && (
                      <button
                        className="os-link"
                        disabled={disabled}
                        onClick={() => {
                          preview(undefined);
                          locate({ ...e, id: '' }, piece);
                        }}
                      >
                        Word · {piece.label}
                      </button>
                    )}
                    {(e.resolved || e.state) && <small>{feedbackStatus(e, t)}</small>}
                  </div>
                  {(e.author || e.date || external) && (
                    <small title={e.date}>
                      {[
                        e.author,
                        displayDate(e.date),
                        external && canLocate && !e.pdf ? location : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  )}
                  {e.body && <p>{e.body}</p>}
                  {e.quote && <p className="os-mark-quote">{e.quote}</p>}
                  {!e.quote && e.nearby && (
                    <details>
                      <summary>{t('Nearby text')}</summary>
                      <p>{e.nearby}</p>
                    </details>
                  )}
                  {e.visual && <small>{t('Check the original mark visually.')}</small>}
                  {e.kind === 'comment' && !e.word && !e.pdf && (
                    <small>{t('No anchor in the file')}</small>
                  )}
                  {e.clipped && <small>{t('Excerpt shortened')}</small>}
                  {!!replies.length && (
                    <details className="os-replies">
                      <summary>
                        {t('Replies')} · {replies.length}
                      </summary>
                      {replies.map((r) => (
                        <div key={r.id}>
                          <small>
                            {[r.author, displayDate(r.date), feedbackStatus(r, t)]
                              .filter(Boolean)
                              .join(' · ')}
                          </small>
                          <p>{r.body || t('Check the original mark visually.')}</p>
                        </div>
                      ))}
                    </details>
                  )}
                  {!external &&
                    !indexing &&
                    !current.reviewOnly &&
                    e.kind === 'comment' &&
                    e.word &&
                    e.quote &&
                    !selection &&
                    !e.resolved && (
                      <small>
                        {t(
                          'This range is protected. Review the note and choose the text manually.',
                        )}
                      </small>
                    )}
                  {external && e.quote && !selection && !e.resolved && !isRevision(e.kind) && (
                    <small>
                      {t('No unique editable match. Select the passage in Word yourself.')}
                    </small>
                  )}
                  <div className="os-line">
                    <button
                      disabled={disabled || busy}
                      onClick={() => review([{ entry: e, replies, selection }], true)}
                    >
                      {t(selection ? 'Review with text' : 'Add as reference')}
                    </button>
                    {reply &&
                      !external &&
                      !current.reviewOnly &&
                      !feedback.partial &&
                      replyTarget(e) && (
                        <button
                          disabled={disabled || busy || indexing || pending}
                          onClick={() => reply(e)}
                        >
                          {t('Write reply')}
                        </button>
                      )}
                    {enterEditor && !external && piece && !selection && (
                      <button onClick={() => enterEditor(e)} disabled={busy || disabled}>
                        {t('Edit here')}
                      </button>
                    )}
                    {eligible(e) && (
                      <label title={t('Local checklist only. The file status stays unchanged.')}>
                        <input
                          type="checkbox"
                          checked={selected}
                          disabled={pending || !done || !marks?.has(e.id)}
                          onChange={() => void mark(e)}
                        />
                        {t('Handled')}
                      </label>
                    )}
                  </div>
                </article>
              );
            })}
            {!matching.length && <p className="os-info">{t('No matches')}</p>}
          </div>
          {pager}
          <small>{t('Local checklist only. The file status stays unchanged.')}</small>
          {matching.length > 1 && (
            <div className="os-bottom os-line os-batch-feedback">
              <button disabled={busy || disabled} onClick={() => review(cards)}>
                {t(pages > 1 ? 'Review this page' : 'Review notes')} · {cards.length}
              </button>
              {actionable.length > 1 && (
                <button
                  className="os-primary"
                  title={t(
                    'Preview pending notes on this page with their editable text, one per paragraph.',
                  )}
                  disabled={busy || disabled || pending}
                  onClick={() => review(actionable, true)}
                >
                  {t('With excerpts')} · {actionable.length}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}
