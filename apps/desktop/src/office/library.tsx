import { useEffect, useRef, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, BookmarkPlus, LoaderCircle, Search, LibraryBig } from 'lucide-react';
import type { HostSnapshot } from '@dlow-pet/contracts';
import {
  referenceFile,
  type OfficeFile,
  type OfficeSource,
} from '../../../../packages/contracts/src/office';
import { command } from '../host';
import { select, type Slice, type Piece } from './document';
import { processFile } from './jobs';
import { SourceCache } from './source-cache';
import { matchQuery, notebookTopics } from './research';

type Source = { name: string; source: OfficeSource };
type Note = { revision: string; note: string };
type Props = {
  state: HostSnapshot;
  current: Piece[];
  locate: (piece: Piece) => void;
  source: OfficeSource;
  add: (s: Slice[], focus?: boolean) => void;
  report: (e: unknown) => void;
  onDirty: (v: boolean) => void;
};

export function Library({ state, source, current, locate, add, report, onDirty }: Props) {
  const { t } = useTranslation();
  const sessionId = state.activeSessionId;
  const workspace = state.sessions.find((s) => s.id === sessionId)?.workspace;
  const workspaceId = workspace?.id;
  const cache = useMemo(() => new SourceCache(), [sessionId, workspaceId]);
  const [saved, setSaved] = useState<Note>();
  const [draft, setDraft] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [topic, setTopic] = useState('');
  const [showCount, setShowCount] = useState(8);
  const topics = useMemo(() => notebookTopics(draft), [draft]);
  const related = useMemo(() => {
    const match = matchQuery(topic);
    return topic ? current.filter((p) => p.text.trim() && match(p)) : [];
  }, [current, topic]);
  const [files, setFiles] = useState<Source[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [term, setTerm] = useState('');
  const [filter, setFilter] = useState('');
  const [progress, setProgress] = useState('');
  const [results, setResults] = useState<Slice[]>();
  const [skipped, setSkipped] = useState<string[]>([]);
  const [limited, setLimited] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const request = <T,>(action: string, data = {}) =>
    command<T>('office_action', { sessionId, workspaceId, action, ...data });
  useEffect(() => {
    let live = true;
    void request<Note>('note')
      .then((data) => {
        if (live) {
          setDraft(data.note);
          setSaved(data);
        }
      })
      .catch(report);
    const attachments = state.assets
      .filter(
        (a) =>
          a.sessionId === sessionId &&
          referenceFile.test(a.name) &&
          (!('assetId' in source) || source.assetId !== a.id),
      )
      .map((a) => ({ name: a.name, source: { assetId: a.id } }));
    setFiles(attachments);
    if (workspaceId)
      void command<{ files: string[]; truncated?: boolean }>('workspace_action', {
        sessionId,
        action: 'workspace_index',
        args: {},
      })
        .then((index) => {
          if (!live) return;
          const folder = index.files
            .filter(
              (path) =>
                referenceFile.test(path) &&
                !/(^|\/)(\.|~\$)/.test(path) &&
                (!('path' in source) || source.path !== path),
            )
            .map((path) => ({ name: path, source: { workspaceId, path } }));
          setFiles([...attachments, ...folder]);
          setLimited(!!index.truncated);
        })
        .catch(report);
    return () => {
      live = false;
      abort.current?.abort();
    };
  }, [sessionId, workspaceId]);
  const changed = !!saved && saved.note !== draft;
  const noteText = excerpt.trim() ? excerpt : draft;
  useEffect(() => {
    onDirty(changed);
  }, [changed, onDirty]);
  async function save() {
    try {
      const data = await request<Note>('save_note', { note: draft, revision: saved?.revision });
      setSaved(data);
    } catch (e) {
      report(e);
    }
  }
  const choices = useMemo(() => {
    const needle = filter.toLowerCase();
    return files
      .map((file, i) => ({ ...file, i }))
      .filter((f) => !needle || f.name.toLowerCase().includes(needle));
  }, [filter, files]);
  async function search() {
    const controller = new AbortController();
    abort.current = controller;
    const failed: string[] = [];
    const found: Slice[] = [];
    const match = matchQuery(term);
    setResults(undefined);
    setSkipped([]);
    try {
      for (const [j, i] of selected.entries()) {
        if (controller.signal.aborted) return;
        const source = files[i];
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
            pieces = (await processFile(file, controller.signal)).pieces;
            cache.put(key, file.base, pieces);
          }
          let count = 0;
          for (const p of pieces) {
            if (!p.text.trim() || !match(p)) continue;
            if (++count > 30) break;
            found.push({
              key: i + '-' + file.base + '-' + p.key,
              offset: 0,
              label: source.name.slice(-210) + ' · ' + p.label,
              text: p.text,
              display: p.display,
              editable: false,
              external: file.base,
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
      <div className="os-heading">
        <LibraryBig size={17} />
        {workspace?.name || t('This conversation')} · {t('Research notebook')}
      </div>
      <textarea
        rows={5}
        disabled={!saved}
        maxLength={24000}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setExcerpt('');
        }}
        onSelect={(e) => {
          const area = e.currentTarget;
          setExcerpt(area.value.slice(area.selectionStart, area.selectionEnd));
        }}
        placeholder={t('Research question, terminology, supervisor feedback and source excerpts…')}
      />
      <div className="os-line">
        <button disabled={!changed} onClick={() => void save()}>
          {t(changed ? 'Save notebook' : 'Saved locally')}
        </button>
        <button
          disabled={!noteText.trim() || noteText.length > 12000}
          onClick={() =>
            add(
              [
                {
                  external: 'note',
                  label: t('Research notebook'),
                  key: 'note',
                  text: noteText,
                  editable: false,
                  offset: 0,
                },
              ],
              true,
            )
          }
        >
          <BookOpen size={13} />
          {t(excerpt.trim() ? 'Use selected text' : 'Use as reference')}
        </button>
      </div>
      {noteText.length > 12000 && (
        <small>{t('Select up to 12,000 characters in the notebook to use as a reference.')}</small>
      )}
      <small>
        {t('Notes stay local. Only added excerpts are sent when you request a review.')}
      </small>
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
                setResults(undefined);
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
        {t('Search sources')} · {files.length}
      </div>
      <small>{t('Choose up to 12 files. Up to 30 hits per file. PDF text only.')}</small>
      {limited && <p className="os-warning">{t('Folder list truncated')}</p>}
      {files.length > 0 ? (
        <>
          <input
            value={filter}
            placeholder={t('Filter by filename')}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="os-scroll">
            {choices.slice(0, 250).map(({ name, i }) => (
              <label key={i} title={name}>
                <input
                  type="checkbox"
                  disabled={!!progress || (!selected.includes(i) && selected.length >= 12)}
                  checked={selected.includes(i)}
                  onChange={() =>
                    setSelected((list) =>
                      list.includes(i) ? list.filter((n) => n !== i) : [...list, i],
                    )
                  }
                />
                {name}
              </label>
            ))}
          </div>
          <div className="os-line">
            <button
              disabled={!!progress}
              onClick={() =>
                setSelected(selected.length ? [] : choices.slice(0, 12).map((c) => c.i))
              }
            >
              {selected.length ? t('Clear selection') : t('Select files')} · {selected.length}
            </button>
          </div>
          <div className="os-search">
            <Search size={15} />
            <input
              value={term}
              disabled={!!progress}
              onChange={(e) => {
                setTerm(e.target.value);
                setResults(undefined);
              }}
              placeholder={t('Keywords or cell address')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && selected.length && !progress) void search();
              }}
            />
            <button
              disabled={!selected.length}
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
          {results?.map((p) => (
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
                  disabled={!saved || draft.length + p.text.length + p.label.length + 10 > 24000}
                  onClick={() => {
                    setExcerpt('');
                    setDraft((text) =>
                      [text, '[' + p.label + ']\n' + p.text].filter(Boolean).join('\n\n'),
                    );
                  }}
                >
                  <BookmarkPlus size={13} />
                  {t('Clip to notebook')}
                </button>
              </div>
            </article>
          ))}
        </>
      ) : (
        <p className="os-info">
          {t('Open a project folder or add reference files to this conversation first.')}
        </p>
      )}
    </>
  );
}
