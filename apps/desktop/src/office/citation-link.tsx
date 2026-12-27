import { useState } from 'react';
import type { FigureLink, PaperObject } from './figure-index';
import { BookOpen, LocateFixed, Presentation } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { select, type Piece, type Slice } from './document';
import type { inspectThesis } from './research';
type Props = {
  link: ReturnType<typeof inspectThesis>['links'][number] | FigureLink;
  fromPaper?: (item: PaperObject) => void;
  partial: boolean;
  locate: (p: Piece) => void;
  add: (items: Slice[], focus?: boolean) => void;
};

// Keep the duplicate-number choice local to this file and this numbered
// citation. A different paragraph with the same number is never auto-paired.
export function CitationLink({ link, fromPaper, locate, add, partial }: Props) {
  const { t } = useTranslation();
  const { uses } = link;
  const exhibit = 'objects' in link;
  const entry = exhibit
    ? link.objects.length === 1
      ? link.objects[0].caption
      : undefined
    : link.entry;
  const candidates = exhibit
    ? link.objects.length > 1
      ? link.objects.map((o) => o.caption)
      : undefined
    : link.candidates;
  const start = (caption: Piece) => {
    if (!exhibit || !fromPaper) return;
    const item = link.objects.find((o) => o.caption === caption);
    if (!item) return;
    return (
      <button className="os-link" type="button" onClick={() => fromPaper(item)}>
        <Presentation size={13} />
        {t(
          item.kind === 'figure' ? 'Make a slide with this figure' : 'Make a slide with this table',
        )}
      </button>
    );
  };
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
        <strong>{exhibit ? link.label : '[' + link.number + ']'}</strong>
        {entry ? (
          jump(entry)
        ) : (
          <span className="os-warning">
            {t(
              exhibit
                ? candidates
                  ? 'Multiple captions with this number'
                  : 'Caption not confirmed'
                : candidates
                  ? 'Duplicate reference number'
                  : 'No numbered entry found',
            )}
          </span>
        )}
        <small>
          {uses.length} {t(exhibit ? 'Mentioning paragraphs' : 'Citing paragraphs')}
        </small>
      </div>
      {entry && <p>{entry.text}</p>}
      {entry && start(entry)}
      {candidates && (
        <>
          {!!uses.length && (
            <small>
              {t(
                exhibit
                  ? 'Choose the matching caption to review the text.'
                  : 'Choose the intended entry before reviewing. The document is unchanged.',
              )}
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
                    {t(
                      source === item
                        ? 'Selected for review'
                        : exhibit
                          ? 'Use this caption'
                          : 'Use this entry',
                    )}
                  </button>
                )}
              </div>
              <p>{item.text}</p>
              {start(item)}
            </div>
          ))}
          {listCount < candidates.length && (
            <button onClick={() => more((n) => n + 8)}>{t('Show more')}</button>
          )}
        </>
      )}
      {!uses.length && !partial && !exhibit && (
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
                  {t(
                    source || candidates
                      ? exhibit
                        ? 'Review text with caption'
                        : 'Review with citation'
                      : 'Review passage',
                  )}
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
