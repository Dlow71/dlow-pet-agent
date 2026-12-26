import { CitationLink } from './citation-link';
import { SubmissionCheck } from './submission-check';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LocateFixed, Search, BookOpen, PencilLine, Plus } from 'lucide-react';
import { select, type Piece, type Slice } from './document';
import { heading, inspectThesis, matchQuery, section, citationNumbers } from './research';
import type { DeskFormat } from '../../../../packages/contracts/src/office';

type NavigatorProps = {
  checks?: boolean;
  file: { name: string; bytes: Uint8Array };
  feedback: () => void;
  pieces: Piece[];
  format: DeskFormat;
  add: (s: Slice[], focus?: boolean) => void;
  locate: (p: Piece) => void;
  selected: Slice[];
};

export function Navigator({
  checks,
  file,
  feedback,
  pieces,
  format,
  add,
  locate,
  selected,
}: NavigatorProps) {
  const { t } = useTranslation();
  const word = format === 'docx';
  const hasNotes = useMemo(
    () => format === 'pptx' && pieces.some((p) => p.at.kind === 'speakerNote'),
    [format, pieces],
  );
  const [mode, setMode] = useState(checks && word ? 'Checks' : 'All');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(45);
  const data = useMemo(() => inspectThesis(word ? pieces : []), [pieces, word]);
  const match = useMemo(() => matchQuery(query), [query]);
  const citations = mode === 'Citations';
  const needle = citationNumbers(query.trim());
  const links = useMemo(
    () =>
      citations
        ? data.links.filter(
            ({ number, entry, candidates, uses }) =>
              !query.trim() ||
              ('[' + number + ']').includes(needle) ||
              candidates?.some(match) ||
              (entry && match(entry)) ||
              uses.some((p) => match(p)),
          )
        : [],
    [data, match, query, citations, needle],
  );
  const items = useMemo(() => {
    if (mode === 'Citations') return [];
    const pages = new Set<number>();
    function firstOnPage(piece: Piece) {
      const { at } = piece;
      if (at.kind !== 'pptx' || pages.has(at.page)) return false;
      pages.add(at.page);
      return true;
    }
    const found =
      mode === 'Checks'
        ? data.findings
        : pieces
            .filter(
              (p) =>
                p.text.trim() &&
                ((mode === 'All' && p.at.kind !== 'speakerNote') ||
                  (mode === 'Speaker notes' && p.at.kind === 'speakerNote') ||
                  (mode === 'Outline' && heading(p)) ||
                  (mode === 'Formulas' && p.at.kind === 'xlsx' && p.at.formula) ||
                  (mode === 'Slide titles' && firstOnPage(p))),
            )
            .map((piece) => ({ piece, message: '', detail: '' }));
    return found.filter(({ piece }) => match(piece));
  }, [mode, query, pieces, data]);
  return (
    <>
      <div className="os-search">
        <Search size={15} />
        <input
          aria-label={t('Find in document')}
          placeholder={t('Find in document')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(45);
          }}
        />
      </div>
      <div className="os-line">
        {[
          'All',
          ...(word
            ? ['Outline', 'Citations', 'Checks']
            : format === 'xlsx'
              ? ['Formulas']
              : format === 'pptx'
                ? ['Slide titles', ...(hasNotes ? ['Speaker notes'] : [])]
                : []),
        ].map((x) => (
          <button
            key={x}
            data-on={mode === x}
            onClick={() => {
              setMode(x);
              setLimit(45);
            }}
          >
            {t(x)}
            {x === 'Checks' && data.findings.length > 0 ? ' ' + data.findings.length : ''}
          </button>
        ))}
        {(mode !== 'Checks' || !!query.trim()) && (
          <small>{citations ? links.length : items.length}</small>
        )}
      </div>
      {data.partial && (citations || mode === 'Checks') && (
        <p className="os-warning">
          {t('The citation index is partial. Check the remaining entries in the document.')}
        </p>
      )}
      {citations && (
        <>
          <p className="os-info">
            {t(
              'Match bracketed numbers to bibliography entries. Check the original source before accepting a claim.',
            )}
          </p>
          {links.slice(0, limit).map((link) => (
            <CitationLink
              link={link}
              key={link.number}
              locate={locate}
              add={add}
              partial={data.partial}
            />
          ))}
        </>
      )}
      {mode === 'Checks' && query.trim() && (
        <button className="os-link" type="button" onClick={() => setQuery('')}>
          {t('Clear search to see file checks')}
        </button>
      )}
      {mode === 'Checks' && !query.trim() && (
        <SubmissionCheck file={file} pieces={pieces} locate={locate} feedback={feedback} />
      )}
      {mode === 'Checks' && (
        <div className="os-info">
          {t(
            'Checks use literal numbered citations, heading styles, placeholders and repeated paragraphs.',
          )}
          <br />
          {data.citations.size} {t('Cited numbers')} · {data.bibliography.size}{' '}
          {t('Numbered entries')}
        </div>
      )}
      {mode === 'Speaker notes' && (
        <small>
          {t(
            'Click a note number to show its slide. Only notes you add as references are included in a review.',
          )}
        </small>
      )}
      {(format === 'pdf' || !!query.trim()) && !items.length && (
        <p className="os-info">{t(pieces.length ? 'No matches' : 'No readable text')}</p>
      )}
      {items.length > 1 && items.length <= 24 && query.trim() && (
        <button
          className="os-link"
          onClick={() =>
            add(
              items.map(({ piece }) => select(piece)),
              true,
            )
          }
        >
          <Plus size={13} />
          {t('Add all matches')}
        </button>
      )}
      {items.slice(0, limit).map(({ piece, message, detail }, i) => {
        const chosen = selected.some((p) => !p.external && p.key === piece.key);
        return (
          <article className="os-block" key={piece.key + i} data-chosen={chosen}>
            <div className="os-line">
              <button className="os-link" onClick={() => locate(piece)}>
                <LocateFixed size={13} />
                {piece.at.kind === 'speakerNote'
                  ? piece.label.replace('Notes', t('Speaker notes'))
                  : piece.label}
              </button>
              {message && (
                <strong className="os-warning">
                  {t(message)} {detail}
                </strong>
              )}
            </div>
            <p>{piece.text}</p>
            {piece.display && (
              <small>
                {t('Displayed value')} · {piece.display}
              </small>
            )}
            <div className="os-line">
              {!piece.readOnly && (
                <button onClick={() => add([select(piece)], true)}>
                  <PencilLine size={13} />
                  {t('Revise')}
                </button>
              )}
              <button onClick={() => add([{ ...select(piece), editable: false }])}>
                <BookOpen size={13} />
                {t('Reference')}
              </button>
              {heading(piece) && (
                <button
                  onClick={() =>
                    add(
                      section(pieces, piece).map((p) => select(p)),
                      true,
                    )
                  }
                >
                  {t('Section text')}
                </button>
              )}
              {chosen && <small>✓</small>}
            </div>
          </article>
        );
      })}
      {mode !== 'Checks' && !query.trim() && !items.length && !links.length && (
        <p className="os-info">{t('No matches in this view')}</p>
      )}
      {(items.length > limit || links.length > limit) && (
        <button className="os-link" onClick={() => setLimit(limit + 45)}>
          {t('Read more')}
        </button>
      )}
    </>
  );
}
