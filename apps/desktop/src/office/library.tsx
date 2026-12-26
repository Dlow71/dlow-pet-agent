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
import {
  sourceLimit,
  type OfficeFile,
  type OfficeSource,
} from '../../../../packages/contracts/src/office';
import { command } from '../host';
import { select, type Slice, type Piece } from './document';
import { processFile } from './jobs';
import { feedbackLocation, feedbackThreads } from '../../../../packages/contracts/src/feedback';
import { feedbackText } from './feedback';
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
  const { t } = useTranslation();
  const workspaceId = workspace?.id;
  const cache = useMemo(() => new SourceCache(), [sessionId, workspaceId]);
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
  const request = <T,>(action: string, data = {}) =>
    command<T>('office_action', { sessionId, workspaceId, action, ...data });
  useEffect(() => () => abort.current?.abort(), []);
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
    const failed: string[] = [];
    const updated: string[] = [];
    const found: Slice[] = [];
    const match = matchQuery(term);
    reset();
    try {
      for (const [j, i] of selected.entries()) {
        if (controller.signal.aborted) return;
        const source = files.get(i);
        if (!source) continue;
        setProgress(j + 1 + ' / ' + selected.length + ' · ' + source.name);
        try {
          const key = JSON.stringify(source.source);
          const prior = cache.get(key);
          const file = await request<OfficeFile | { base: string; unchanged: true }>('reference', {
            source: source.source,
            base: prior?.base,
          });
          if (controller.signal.aborted) return;
          let pieces: Piece[];
          if ('unchanged' in file) {
            if (!prior || prior.base !== file.base) throw new Error('File changed on disk');
            pieces = prior.pieces;
          } else {
            const indexed = await processFile(
              { ...file, preferQuickReview: true },
              controller.signal,
            );
            pieces = indexed.pieces;
            if (indexed.feedback) {
              const entries = feedbackThreads(indexed.feedback.entries);
              pieces = [
                ...entries.map((thread): Piece => ({
                  at: { kind: 'reference' },
                  label: t('Feedback') + ' · ' + feedbackLocation(thread.entry),
                  text: feedbackText(thread, t).slice(0, 12000),
                  readOnly: true,
                  key: 'feedback-' + thread.entry.id,
                })),
                ...pieces,
              ];
              if (!pieces.length) throw new Error('No readable text');
            }
            if (prior && prior.base !== file.base) updated.push(source.name);
            cache.put(key, file.base, pieces);
          }
          let count = 0;
          for (const p of pieces) {
            if (p.at.kind === 'speakerNote' || !p.text.trim() || !match(p)) continue;
            if (++count > 30) {
              failed.push(
                source.name +
                  ' · ' +
                  t('Showing the first 30 matches. Narrow the search to see more.'),
              );
              break;
            }
            found.push({
              key: i + '-' + file.base + '-' + p.key,
              offset: 0,
              label: sourceInfo(source, t).shortName.slice(-210) + ' · ' + p.label,
              text: p.text,
              display: p.display,
              editable: false,
              external: file.base,
              ...(p.key.startsWith('feedback-') && current.some((item) => item.at.kind === 'docx')
                ? {
                    feedback: true,
                    feedbackId: p.key.slice('feedback-'.length),
                    feedbackOrigin: {
                      name: source.name,
                      source: source.source,
                      imported: source.imported,
                    },
                  }
                : {}),
            });
          }
        } catch (e) {
          if (!controller.signal.aborted)
            failed.push(
              source.name + ' · ' + t(e instanceof Error ? e.message : 'File unavailable'),
            );
        }
      }
      if (!controller.signal.aborted) {
        setChanges(updated);
        setResults(found);
        setSkipped(failed);
      }
    } finally {
      setProgress('');
      abort.current = null;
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
              disabled={!selected.length || loading || !!saving}
              onClick={() => (progress ? abort.current?.abort() : void search())}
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
