import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, LocateFixed, Undo2, Search, LoaderCircle } from 'lucide-react';
import type { OfficeFile, OfficeVersion } from '../../../../packages/contracts/src/office';
import { difference, targets, type Change, type Comparison } from './comparison';
import { plan, select, type Piece } from './document';
import { processFile } from './jobs';
import './version-compare.css';

type Props = {
  current: OfficeFile & { pieces: Piece[] };
  version: OfficeVersion | 'origin' | 'base';
  fetchPrevious: () => Promise<Pick<OfficeFile, 'name' | 'bytes'>>;
  close: () => void;
  locate: (p: Piece) => void;
  restore: (p: Piece, value: string) => void;
  disabled: boolean;
};
const badges = {
  edited: 'Edited text',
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
  if (c.kind === 'result') return <code>{c.after}</code>;
  if (!c.before || !c.after || c.before.length + c.after.length > 24000)
    return (
      <>
        {c.before && <del>{c.before}</del>}
        {c.after && <ins>{c.after}</ins>}
      </>
    );
  const { prefix, removed, inserted, suffix } = difference(c.before, c.after);
  const fold = prefix.length > 100 || suffix.length > 100;
  return (
    <>
      <div className="os-change-text">
        {prefix.length > 100 ? '…' + Array.from(prefix).slice(-90).join('') : prefix}
        {removed && <del>{removed}</del>}
        {inserted && <ins>{inserted}</ins>}
        {suffix.length > 100 ? Array.from(suffix).slice(0, 90).join('') + '…' : suffix}
      </div>
      {fold && (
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
    return changes.map((change, i) => ({ change, piece: index[i], i }));
  }, [changes, current.pieces]);
  const calculated = items.filter((x) => x.change.kind === 'result').length;
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter(
      ({ change: c }) =>
        (showResults || c.kind !== 'result' || calculated === items.length) &&
        (!needle ||
          [c.label, c.before, c.after, c.result, c.previousResult].some((s) =>
            s?.toLowerCase().includes(needle),
          )),
    );
  }, [items, query, calculated, showResults]);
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
                ? 'Compares accepted text by paragraph. Check formatting and review marks in the document.'
                : /\.xlsx$/i.test(current.name)
                  ? 'Compares indexed cells, formulas and their results. Look at charts and hidden sheets separately.'
                  : 'Compares indexed slide text and speaker notes. Check layouts, hidden slides and charts separately.',
            )}
          </small>
          {result.diff.truncated && (
            <small className="os-warning">
              {t('Only part of this comparison fits in the preview.')}
            </small>
          )}
          {calculated > 0 && calculated !== items.length && (
            <label className="os-line">
              <input
                type="checkbox"
                checked={showResults}
                onChange={(e) => setShowResults(e.target.checked)}
              />
              {t('Include calculated results · {{count}}', { count: calculated })}
            </label>
          )}
          {items.length > 3 && (
            <div className="os-search">
              <Search size={14} />
              <input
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
          {!!items.length && !visible.length && <small>{t('No matches')}</small>}
          {visible.slice(0, limit).map(({ change: c, piece, i }) => {
            const display = (s: string) => (c.notes ? s.replace('Notes', t('Speaker notes')) : s);
            const label =
              (c.previousLabel ? display(c.previousLabel) + ' → ' : '') + display(c.label);
            return (
              <article key={i} className="os-block os-diff">
                <div className="os-line">
                  {piece ? (
                    <button className="os-link" onClick={() => locate(piece)}>
                      <LocateFixed size={13} />
                      {label}
                    </button>
                  ) : (
                    <strong>{label}</strong>
                  )}
                  <small>
                    {t(
                      c.kind === 'edited' && /\.xlsx$/i.test(current.name)
                        ? 'Edited cell'
                        : badges[c.kind],
                    )}
                  </small>
                </div>
                <TextDelta change={c} />
                {(c.previousResult !== undefined || c.result !== undefined) && (
                  <small className="os-change-result">
                    {t('Displayed value')} · <bdi>{c.previousResult ?? '—'}</bdi> →{' '}
                    <bdi>{c.result ?? '—'}</bdi>
                  </small>
                )}
                {piece && canUndo(piece, c) && (
                  <button
                    className="os-link"
                    disabled={disabled}
                    onClick={() => restore(piece, c.before!)}
                  >
                    <Undo2 size={13} />
                    {t('Preview undo for this change')}
                  </button>
                )}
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
