import { useEffect, useRef, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BookOpen,
  BookmarkPlus,
  LoaderCircle,
  Search,
  Check,
  RefreshCw,
  Pin,
  Paperclip,
  Folder,
} from 'lucide-react';
import type { HostSnapshot, Workspace } from '@dlow-pet/contracts';
import { sourceLimit, type OfficeSource } from '../../../../packages/contracts/src/office';
import { command } from '../host';
import { select, type Slice, type Piece } from './document';
import { processFile } from './jobs';
import { searchSources, type ReferenceFile } from './source-search';
import { SourceCache } from './source-cache';
import { matchQuery, notebookTopics } from './research';
import { ResearchNotebook } from './research-notebook';
import { clipText } from './note-merge';
import { useSources } from './use-sources';
import { sourceSelection, sourceInfo } from './source-list';
import './library.css';

type Props = {
  state: HostSnapshot;
  sessionId: string;
  workspace?: Workspace | null;
  current: Piece[];
  locate: (piece: Piece) => void;
  source: OfficeSource;
  add: (s: Slice[], focus?: boolean) => void;
  report: (e: unknown) => void;
  onDirty: (v: boolean) => void;
};

export function Library({
  state,
  sessionId,
  workspace,
  source,
  current,
  locate,
  add,
  report,
  onDirty,
}: Props) {
  const { t, i18n } = useTranslation();
  const workspaceId = workspace?.id;
  const cache = useMemo(() => new SourceCache(), [sessionId, workspaceId, i18n.language]);
  const [draft, setDraft] = useState<string>();
  const [clipSelection, setClipSelection] = useState<{ start: number; length: number }>();
  const [topic, setTopic] = useState('');
  const [showCount, setShowCount] = useState(8);
  const topics = useMemo(() => notebookTopics(draft ?? ''), [draft]);
  const related = useMemo(() => {
    const match = matchQuery(topic);
    return topic ? current.filter((p) => p.text.trim() && match(p)) : [];
  }, [current, topic]);
  const [term, setTerm] = useState('');
  const [filter, setFilter] = useState('');
  const [progress, setProgress] = useState('');
  const [results, setResults] = useState<Slice[]>();
  const [skipped, setSkipped] = useState<string[]>([]);
  const [changes, setChanges] = useState<string[]>([]);
  const [visible, setVisible] = useState(60);
  const [fileCount, setFileCount] = useState(100);
  function reset() {
    setResults(undefined);
    setSkipped([]);
    setChanges([]);
    setVisible(60);
  }
  const {
    files,
    selected,
    select: choose,
    pin,
    saving,
    limited,
    attachmentsLimited,
    loading,
    rescan,
  } = useSources({ state, source, sessionId, workspaceId, report, reset });
  const pinned = useMemo(() => sourceSelection(files), [files]);
  const abort = useRef<AbortController | null>(null);
  function stop() {
    abort.current?.abort();
    abort.current = null;
    setProgress('');
  }
  // The attachment catalog can refresh from another window, even while
  // this pane is hidden. Discard any earlier query for a different set.
  const scope = JSON.stringify([sessionId, workspaceId, i18n.language, selected]);
  useEffect(() => {
    reset();
    setProgress('');
    return () => {
      abort.current?.abort();
      abort.current = null;
    };
  }, [scope]);
  const choices = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return Array.from(files.values()).filter(
      (f) => !needle || f.name.toLowerCase().includes(needle),
    );
  }, [filter, files]);
  async function search() {
    if (abort.current || loading || saving || !selected.length) return;
    const controller = new AbortController();
    abort.current = controller;
    reset();
    try {
      const result = await searchSources({
        files: selected.flatMap((id) => files.get(id) ?? []),
        cache,
        term,
        t,
        signal: controller.signal,
        linkFeedback: current.some((p) => p.at.kind === 'docx'),
        parallel: navigator.hardwareConcurrency >= 4,
        progress: setProgress,
        read: (source, base) =>
          command<ReferenceFile>('office_action', {
            sessionId,
            workspaceId,
            action: 'reference',
            source,
            base,
          }),
        index: (file, signal) => processFile({ ...file, preferQuickReview: true }, signal),
      });
      if (result && abort.current === controller) {
        setChanges(result.updated);
        setResults(result.found);
        setSkipped(result.failed);
      }
    } catch (e) {
      if (!controller.signal.aborted) report(e);
    } finally {
      if (abort.current === controller) {
        setProgress('');
        abort.current = null;
      }
    }
  }
  return (
    <>
      <ResearchNotebook
        sessionId={sessionId}
        workspace={workspace}
        draft={draft}
        update={setDraft}
        selection={clipSelection}
        add={add}
        report={report}
        onDirty={onDirty}
      />
      <small>
        {t(
          'Link topics with [[double brackets]] to find them in this document and search selected files.',
        )}
      </small>
      {topics.length > 0 && (
        <div className="os-line">
          {topics.map((label) => (
            <button
              key={label}
              disabled={!!progress}
              data-on={label === topic}
              onClick={() => {
                setShowCount(8);
                setTopic(label === topic ? '' : label);
                setTerm(label === topic ? '' : label);
                reset();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {topics.includes(topic) && (
        <>
          <div className="os-heading">
            {t('In this document')} · {related.length}
          </div>
          {related.length > 0 && (
            <div className="os-scope">
              {related.slice(0, showCount).map((piece) => (
                <article className="os-block" key={piece.key}>
                  <button className="os-link" onClick={() => locate(piece)}>
                    {piece.label} ↗
                  </button>
                  <p>{piece.text}</p>
                  <div className="os-line">
                    {!piece.readOnly && (
                      <button onClick={() => add([select(piece)], true)}>{t('Revise')}</button>
                    )}
                    <button onClick={() => add([{ ...select(piece), editable: false }])}>
                      {t('Reference')}
                    </button>
                  </div>
                </article>
              ))}
              {related.length > showCount && (
                <button onClick={() => setShowCount((count) => count + 16)}>
                  {t('Read more')}
                </button>
              )}
            </div>
          )}
        </>
      )}
      <div className="os-heading">
        <span>
          {t('Search sources')} · {files.size}
        </span>
        <button
          type="button"
          className="os-sources-refresh"
          title={t('Refresh sources')}
          aria-label={t('Refresh sources')}
          disabled={!!progress || !!saving || loading}
          onClick={rescan}
        >
          <RefreshCw size={14} className={loading ? 'spin' : ''} />
        </button>
      </div>
      <small>
        {t(
          'Pinned project files follow this project. Attachments stay in this chat. Search reads up to 12 files.',
        )}
      </small>
      {attachmentsLimited && (
        <p className="os-warning">
          {t('Only the latest 2,000 documents in this chat are listed.')}
        </p>
      )}
      {limited && <p className="os-warning">{t('Folder list truncated')}</p>}
      {files.size > 0 ? (
        <>
          <input
            value={filter}
            placeholder={t('Filter by filename')}
            aria-label={t('Filter by filename')}
            onChange={(e) => {
              setFilter(e.target.value);
              setFileCount(100);
            }}
          />
          <div className="os-scroll os-sources" aria-busy={loading}>
            {choices.slice(0, fileCount).map((item) => {
              const { name, source, id, pinned } = item;
              const { origin: label, shortName, byline, identity } = sourceInfo(item, t);
              const title = t(pinned ? 'Unpin {{name}}' : 'Pin {{name}}', { name: shortName });
              return (
                <div className="os-source-row" key={id} data-pinned={pinned}>
                  <label title={name + ' · ' + byline}>
                    <input
                      type="checkbox"
                      disabled={
                        !!progress ||
                        !!saving ||
                        loading ||
                        (!selected.includes(id) && selected.length >= sourceLimit)
                      }
                      checked={selected.includes(id)}
                      onChange={() =>
                        choose(
                          selected.includes(id)
                            ? selected.filter((v) => v !== id)
                            : [...selected, id],
                        )
                      }
                    />
                    {'assetId' in source ? (
                      <Paperclip size={13} aria-label={label} />
                    ) : (
                      <Folder size={13} aria-label={label} />
                    )}
                    <span>
                      {name}
                      {identity && <small>{identity}</small>}
                    </span>
                  </label>
                  <button
                    type="button"
                    aria-label={title}
                    aria-pressed={pinned}
                    title={title}
                    disabled={!!progress || !!saving || loading}
                    onClick={() => void pin(item)}
                  >
                    {saving === id ? (
                      <LoaderCircle size={14} className="spin" />
                    ) : (
                      <Pin size={14} fill={pinned ? 'currentColor' : 'none'} />
                    )}
                  </button>
                </div>
              );
            })}
            {!choices.length && <small>{t('No matching files')}</small>}
            {fileCount < choices.length && (
              <button onClick={() => setFileCount((n) => n + 150)}>{t('Show more')}</button>
            )}
          </div>
          <div className="os-line">
            <button
              disabled={!!progress || !!saving || loading || (!selected.length && !choices.length)}
              onClick={() =>
                choose(selected.length ? [] : choices.slice(0, sourceLimit).map((c) => c.id))
              }
            >
              {selected.length ? t('Clear selection') : t('Select files')} · {selected.length}
            </button>
            {!!pinned.length && (
              <button
                disabled={
                  !!progress ||
                  !!saving ||
                  loading ||
                  (selected.length === pinned.length && pinned.every((id) => selected.includes(id)))
                }
                onClick={() => choose(pinned)}
              >
                <Pin size={12} />
                {t('Use pinned')} · {pinned.length}
              </button>
            )}
          </div>
          <div className="os-search">
            <Search size={15} />
            <input
              value={term}
              disabled={!!progress}
              onChange={(e) => {
                setTerm(e.target.value);
                reset();
              }}
              aria-label={t('Keywords or cell address')}
              placeholder={t('Keywords or cell address')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && !progress) void search();
              }}
            />
            <button
              disabled={!progress && (!selected.length || loading || !!saving)}
              onClick={() => (progress ? stop() : void search())}
            >
              {t(progress ? 'Stop' : 'Search')}
            </button>
          </div>
          {progress && (
            <small>
              <LoaderCircle size={12} className="spin" /> {progress}
            </small>
          )}
          {changes.length > 0 && (
            <small role="status">
              {t('Source changed. Showing the latest text.')} {changes.join(' · ')}
            </small>
          )}
          {skipped.map((s, i) => (
            <p className="os-warning" key={i}>
              {s}
            </p>
          ))}
          {results && (
            <small>
              {results.length} {t('Source excerpts')}
            </small>
          )}
          {results?.slice(0, visible).map((p) => {
            const clip = clipText(p.label, p.text, p.display);
            const start = draft?.indexOf(clip) ?? -1;
            const clipped = start >= 0;
            const nextLength = (draft ? draft.length + 2 : 0) + clip.length;
            return (
              <article className="os-block" key={p.key}>
                <strong>{p.label}</strong>
                <p>{p.text}</p>
                {p.display && (
                  <small>
                    {t('Displayed value')} · {p.display}
                  </small>
                )}
                <div className="os-line">
                  <button onClick={() => add([p])}>
                    <BookOpen size={13} />
                    {t('Reference')}
                  </button>
                  <button
                    disabled={draft === undefined || (!clipped && nextLength > 24000)}
                    onClick={() => {
                      if (clipped) {
                        setClipSelection({ start, length: clip.length });
                      } else {
                        setDraft((text) => [text, clip].filter(Boolean).join('\n\n'));
                      }
                    }}
                  >
                    {clipped ? <Check size={13} /> : <BookmarkPlus size={13} />}
                    {t(clipped ? 'Locate excerpt' : 'Clip to notebook')}
                  </button>
                  {!clipped && nextLength > 24000 && (
                    <small>{t('This excerpt exceeds the notebook limit.')}</small>
                  )}
                </div>
              </article>
            );
          })}
          {results && visible < results.length && (
            <button onClick={() => setVisible((n) => n + 40)}>{t('Show more')}</button>
          )}
        </>
      ) : loading ? (
        <small role="status">{t('Loading…')}</small>
      ) : (
        <p className="os-info">
          {t('Open a project folder or add reference files to this conversation first.')}
        </p>
      )}
    </>
  );
}
