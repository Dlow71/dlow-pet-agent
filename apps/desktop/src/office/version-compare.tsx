import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, LocateFixed, Undo2, Search, LoaderCircle } from 'lucide-react';
import type { OfficeFile } from '../../../../packages/contracts/src/office';
import type { DocumentFeedback } from '../../../../packages/contracts/src/feedback';
import { remarkAnchors, targets, type Change, type Comparison } from './comparison';
import { plan, select, type ComparedVersion, type Piece, type Slice } from './document';
import { changeKey, changeReference, visibleDelta, paragraphPreview } from './change-reference';
import { processFile } from './jobs';
import { RevisionPair } from './revision-pair';
import { layoutChanges } from './layout-changes';
import './version-compare.css';

type Props = {
  current: OfficeFile & { pieces: Piece[]; checksum: string; feedback?: DocumentFeedback };
  previewThread: (id?: string) => void;
  autoPreview: boolean;
  thread?: string;
  version: ComparedVersion;
  focusKey?: string;
  selected: Slice[];
  toggle: (key: string, reference?: Slice) => void;
  fetchPrevious: () => Promise<Pick<OfficeFile, 'name' | 'bytes'>>;
  close: () => void;
  locate: (p: Piece) => void;
  restore: (p: Piece, value: string) => void;
  disabled: boolean;
};
const badges = {
  edited: 'Edited text',
  formatted: 'Format change',
  added: 'Added content',
  removed: 'Removed content',
  result: 'Updated result',
};

function canUndo(piece: Piece | undefined, c: Change) {
  if (!piece || piece.readOnly || !c.before || c.kind !== 'edited') return false;
  if (
    piece.at.kind === 'xlsx' &&
    ((!piece.at.formula && c.before.startsWith('=')) ||
      (piece.at.formula && !c.before.startsWith('=')))
  )
    return false;
  try {
    plan([piece], [{ selection: select(piece), replacement: c.before }]);
    return true;
  } catch {
    return false;
  }
}

function TextDelta({ change: c }: { change: Change }) {
  const { t } = useTranslation();
  if (c.kind === 'formatted') {
    const text = c.after ?? '';
    if (text.length < 45) return <p dir="auto">{text}</p>;
    return (
      <details className="os-format-context">
        <summary>
          <span dir="auto">{paragraphPreview(text)}</span>
          <span>{t('Collapse paragraph')}</span>
        </summary>
        <p dir="auto">{text}</p>
      </details>
    );
  }
  if (c.kind === 'result') return <code>{c.after}</code>;
  if (!c.before || !c.after || c.before.length + c.after.length > 24000)
    return (
      <>
        {c.before && <del>{c.before}</del>}
        {c.after && <ins>{c.after}</ins>}
      </>
    );
  const { start, removed, inserted, end, folded } = visibleDelta(c.before, c.after);
  if (removed.length + inserted.length > 160)
    return <RevisionPair before={c.before} after={c.after} />;
  return (
    <>
      <div className="os-change-text">
        {start}
        {removed && <del>{removed}</del>}
        {inserted && <ins>{inserted}</ins>}
        {end}
      </div>
      {folded && (
        <details>
          <summary>{t('Full context')}</summary>
          <p>{c.before}</p>
          <p>{c.after}</p>
        </details>
      )}
    </>
  );
}

export function VersionCompare({
  current,
  version,
  previewThread,
  autoPreview,
  thread,
  focusKey,
  selected,
  toggle,
  fetchPrevious,
  close,
  locate,
  restore,
  disabled,
}: Props) {
  const { t, i18n } = useTranslation();
  const [result, setResult] = useState<{ name: string; diff: Comparison }>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(30);
  const [showResults, setShowResults] = useState(false);
  const [showFormat, setShowFormat] = useState(true);
  const [focus, setFocus] = useState(focusKey);
  const references = useMemo(() => new Set(selected.map((s) => s.key)), [selected]);
  useEffect(() => {
    const controller = new AbortController();
    setResult(undefined);
    setError('');
    (async () => {
      const before = await fetchPrevious();
      if (controller.signal.aborted) return;
      const { comparison } = await processFile(
        { name: current.name, bytes: current.bytes, compareWith: before.bytes },
        controller.signal,
      );
      if (!comparison) throw new Error('Comparison unavailable');
      if (!controller.signal.aborted) setResult({ name: before.name, diff: comparison });
    })().catch((e) => {
      if (!controller.signal.aborted)
        setError(
          String(e)
            .replace(/^.*?Error:\s*/, '')
            .slice(0, 220),
        );
    });
    return () => controller.abort();
  }, [current.bytes, version]);
  const changes = result?.diff.changes;
  const items = useMemo(() => {
    if (!changes) return [];
    const index = targets(changes, current.pieces);
    const anchors = remarkAnchors(changes, current.pieces, current.feedback);
    return changes.map((change, i) => ({
      change,
      piece: index[i],
      anchor: anchors.get(i),
      i,
      rows: change.formatting ? layoutChanges(change.formatting, t) : undefined,
    }));
  }, [changes, current.pieces, current.feedback, t]);
  const formatted = items.filter((x) => x.change.kind === 'formatted').length;
  const calculated = items.filter((x) => x.change.kind === 'result').length;
  const visible = useMemo(() => {
    if (focus) return items.filter(({ i }) => changeKey(current, version, i) === focus);
    const needle = query.trim().toLowerCase();
    return items.filter(
      ({ change: c, rows }) =>
        (showFormat || c.kind !== 'formatted' || formatted === items.length) &&
        (showResults || c.kind !== 'result' || calculated === items.length) &&
        (!needle ||
          [
            c.label,
            c.remark && t(c.remark.type),
            c.remark?.author,
            c.remark?.context,
            c.before,
            c.after,
            c.result,
            c.previousResult,
            ...(rows?.flatMap((r) => [r.label, r.before, r.after]) ?? []),
          ].some((s) => s?.toLowerCase().includes(needle))),
    );
  }, [items, query, calculated, showResults, formatted, showFormat, focus, current, version, t]);
  // Auto-follow on first opening a compact reply comparison. Don't yank
  // the page back after a deliberate jump to the original layout.
  const opened = useRef<Comparison | undefined>(undefined);
  useEffect(() => {
    if (!result || !autoPreview || opened.current === result.diff) return;
    opened.current = result.diff;
    if (!thread && visible[0]?.anchor) previewThread(visible[0].anchor);
  }, [result, autoPreview, visible, thread, previewThread]);
  return (
    <section className="os-comparison">
      <div className="os-line">
        <button onClick={close}>
          <ArrowLeft size={14} />
          {t('Versions')}
        </button>
        <strong>{t('Compare changes')}</strong>
      </div>
      {!result && !error && (
        <div role="status">
          <LoaderCircle size={14} className="spin" /> {t('Comparing locally…')}
        </div>
      )}
      {error && (
        <p className="os-warning" role="alert">
          {t(error)}
        </p>
      )}
      {result && (
        <>
          <p className="os-info">
            {typeof version === 'string'
              ? result.name
              : new Date(version.created).toLocaleString(i18n.language)}{' '}
            → {t('Working copy')}
          </p>
          <div className="os-heading">
            {t('Differences · {{count}}', { count: result.diff.total })}
          </div>
          <small>
            {t(
              /\.docx$/i.test(current.name)
                ? result.diff.layoutUnavailable
                  ? 'Compare accepted text, comments and replies. Check formatting manually.'
                  : 'Compares accepted text, common formatting, comments and replies. Check pagination, mixed formatting and review status separately.'
                : /\.xlsx$/i.test(current.name)
                  ? 'Compares indexed cells, formulas and their results. Look at charts and hidden sheets separately.'
                  : 'Compares indexed slide text and speaker notes. Check layouts, hidden slides and charts separately.',
            )}
          </small>
          {result.diff.incompleteComments && (
            <small className="os-warning">
              {t('Check visual or incomplete comments in both files.')}
            </small>
          )}
          {result.diff.truncated && (
            <small className="os-warning">
              {t('Only part of this comparison fits in the preview.')}
            </small>
          )}
          {focus && (
            <button
              className="os-link"
              onClick={() => {
                setShowResults(true);
                setFocus(undefined);
              }}
            >
              {t('Show all changes')}
            </button>
          )}
          {!focus && formatted > 0 && formatted !== items.length && (
            <label className="os-line">
              <input
                type="checkbox"
                checked={showFormat}
                onChange={(e) => setShowFormat(e.target.checked)}
              />
              {t('Include format-only changes · {{count}}', { count: formatted })}
            </label>
          )}
          {!focus && calculated > 0 && calculated !== items.length && (
            <label className="os-line">
              <input
                type="checkbox"
                checked={showResults}
                onChange={(e) => setShowResults(e.target.checked)}
              />
              {t('Include calculated results · {{count}}', { count: calculated })}
            </label>
          )}
          {!focus && items.length > 3 && (
            <div className="os-search">
              <Search size={14} />
              <input
                type="search"
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !e.nativeEvent.isComposing && query) {
                    e.stopPropagation();
                    e.preventDefault();
                    setQuery('');
                    setLimit(30);
                  }
                }}
                aria-label={t('Search changes')}
                placeholder={t('Search changes')}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setLimit(30);
                }}
              />
            </div>
          )}
          {!!items.length && !visible.length && <small role="status">{t('No matches')}</small>}
          {visible.length > 0 && visible.length < items.length && (
            <small role="status">
              {t('{{found}} of {{total}} returned', { found: visible.length, total: items.length })}
            </small>
          )}
          {visible.slice(0, limit).map(({ change: c, piece, anchor, i, rows }) => {
            const display = (s: string) => (c.notes ? s.replace('Notes', t('Speaker notes')) : s);
            const label =
              (c.remark ? t(c.remark.type) + ' · ' : '') +
              (c.previousLabel ? display(c.previousLabel) + ' → ' : '') +
              display(c.label);
            const title = t(
              c.kind === 'edited' && /\.xlsx$/i.test(current.name) ? 'Edited cell' : badges[c.kind],
            );
            const key = changeKey(current, version, i);
            const checked = references.has(key);
            return (
              <article key={i} className="os-block os-diff" data-chosen={checked}>
                <div className="os-line">
                  {anchor ? (
                    <button
                      className="os-link os-thread-location"
                      title={t('Show passage')}
                      aria-current={anchor === thread ? 'location' : undefined}
                      disabled={disabled}
                      onClick={() => previewThread(anchor)}
                    >
                      <LocateFixed size={13} />
                      {label}
                    </button>
                  ) : piece ? (
                    <button
                      className="os-link"
                      onClick={() => {
                        previewThread(undefined);
                        locate(piece);
                      }}
                    >
                      <LocateFixed size={13} />
                      {label}
                    </button>
                  ) : (
                    <strong>{label}</strong>
                  )}
                  <small>{title}</small>
                </div>
                {c.remark && (c.remark.author || c.remark.context) && (
                  <small className="os-mark-quote">
                    {c.remark.author && <bdi>{c.remark.author}</bdi>}
                    {c.remark.author && c.remark.context && ' · '}
                    {c.remark.context && <bdi>{c.remark.context}</bdi>}
                  </small>
                )}
                <TextDelta change={c} />
                {c.formatting && (
                  <dl className="os-format-diff">
                    {rows?.map(({ label, before, after }) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>
                          <bdi>{before}</bdi>
                          {' → '}
                          <bdi>{after}</bdi>
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                {(c.previousResult !== undefined || c.result !== undefined) && (
                  <small className="os-change-result">
                    {t('Displayed value')} · <bdi>{c.previousResult ?? '—'}</bdi> →{' '}
                    <bdi>{c.result ?? '—'}</bdi>
                  </small>
                )}
                <div className="os-line os-change-actions">
                  <label>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      aria-label={t('Add as reference') + ' · ' + label}
                      onChange={() =>
                        toggle(
                          key,
                          checked
                            ? undefined
                            : changeReference(
                                current,
                                version,
                                i,
                                c,
                                title + ' · ' + label,
                                t,
                                i18n.language,
                              ),
                        )
                      }
                    />
                    {t('Add as reference')}
                  </label>
                  {piece && canUndo(piece, c) && (
                    <button
                      className="os-link"
                      disabled={disabled}
                      onClick={() => restore(piece, c.before!)}
                    >
                      <Undo2 size={13} />
                      {t(
                        c.formatting
                          ? 'Preview undo for text only'
                          : 'Preview undo for this change',
                      )}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
          {visible.length > limit && (
            <button onClick={() => setLimit(limit + 30)}>{t('Show more')}</button>
          )}
        </>
      )}
    </section>
  );
}
