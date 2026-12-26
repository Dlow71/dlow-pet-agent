import { useState } from 'react';
import { BookOpen, LocateFixed } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { select, type Piece, type Slice } from './document';
import type { inspectThesis } from './research';
type Props = {
  link: ReturnType<typeof inspectThesis>['links'][number];
  partial: boolean;
  locate: (p: Piece) => void;
  add: (items: Slice[], focus?: boolean) => void;
};

// Keep the duplicate-number choice local to this file and this numbered
// citation. A different paragraph with the same number is never auto-paired.
export function CitationLink({
  link: { number, entry, candidates, uses },
  locate,
  add,
  partial,
}: Props) {
  const { t } = useTranslation();
  const [selected, choose] = useState<Piece>();
  const [expanded, expand] = useState(false);
  const [count, show] = useState(12);
  const [listCount, more] = useState(8);
  const source = entry ?? (selected && candidates?.includes(selected) ? selected : undefined);
  const jump = (piece: Piece) => (
    <button type="button" className="os-link" onClick={() => locate(piece)}>
      <LocateFixed size={13} />
      {piece.label}
    </button>
  );
  return (
    <article className="os-block">
      <div className="os-line">
        <strong>[{number}]</strong>
        {entry ? (
          jump(entry)
        ) : (
          <span className="os-warning">
            {t(candidates ? 'Duplicate reference number' : 'No numbered entry found')}
          </span>
        )}
        <small>
          {uses.length} {t('Citing paragraphs')}
        </small>
      </div>
      {entry && <p>{entry.text}</p>}
      {candidates && (
        <>
          {!!uses.length && (
            <small>
              {t('Choose the intended entry before reviewing. The document is unchanged.')}
            </small>
          )}
          {candidates.slice(0, listCount).map((item) => (
            <div key={item.key} className="os-citation-choice">
              <div className="os-line">
                {jump(item)}
                {!!uses.length && (
                  <button
                    type="button"
                    data-on={source === item}
                    aria-pressed={source === item}
                    onClick={() => choose(source === item ? undefined : item)}
                  >
                    {t(source === item ? 'Selected for review' : 'Use this entry')}
                  </button>
                )}
              </div>
              <p>{item.text}</p>
            </div>
          ))}
          {listCount < candidates.length && (
            <button onClick={() => more((n) => n + 8)}>{t('Show more')}</button>
          )}
        </>
      )}
      {!uses.length && !partial && (
        <strong className="os-warning">{t('No matching citation')}</strong>
      )}
      {!!uses.length && (
        <details onToggle={(e) => expand(e.currentTarget.open)}>
          <summary>{t('See in context')}</summary>
          {expanded &&
            uses.slice(0, count).map((use) => (
              <div key={use.key}>
                {jump(use)}
                <p>{use.text}</p>
                <button
                  type="button"
                  disabled={!!candidates && !source}
                  onClick={() =>
                    add(
                      [...(source ? [{ ...select(source), editable: false }] : []), select(use)],
                      true,
                    )
                  }
                >
                  <BookOpen size={13} />
                  {t(source || candidates ? 'Review with citation' : 'Review passage')}
                </button>
              </div>
            ))}
          {expanded && count < uses.length && (
            <button onClick={() => show((n) => n + 12)}>{t('Show more')}</button>
          )}
        </details>
      )}
    </article>
  );
}
