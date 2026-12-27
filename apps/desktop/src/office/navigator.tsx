import { useWording, WordingNote, WordingText } from './wording';
import { CitationLink } from './citation-link';
import { figureIndex, matchingFigures, type PaperObject } from './figure-index';
import { SubmissionCheck } from './submission-check';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LocateFixed, Search, BookOpen, PencilLine, Plus } from 'lucide-react';
import { select, wordParagraph, type Piece, type Slice } from './document';
import type { WritingHint } from '../../../../packages/contracts/src/writing';
import {
  heading,
  inspectThesis,
  matchQuery,
  navigationSearch,
  section,
  citationNumbers,
  type Finding,
} from './research';
import type { DeskFormat } from '../../../../packages/contracts/src/office';

type NavigatorProps = {
  checks?: boolean;
  fromPaper?: (item: PaperObject) => void;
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
  fromPaper,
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
  const indices = useMemo(
    () => (word ? new Map(pieces.map((p, i) => [p, i])) : undefined),
    [pieces, word],
  );
  const match = useMemo(() => matchQuery(query), [query]);
  const citations = mode === 'Citations';
  const wording = mode === 'Wording';
  const exhibits = mode === 'Figures and tables';
  const objects = useMemo(() => (exhibits ? figureIndex(pieces) : undefined), [pieces, exhibits]);
  const figures = useMemo(
    () => (objects ? matchingFigures(objects.links, query) : []),
    [objects, query],
  );
  const scan = useWording(pieces, wording);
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
  const candidates = useMemo<(Finding & { highlight?: WritingHint })[]>(() => {
    if (mode === 'Citations' || exhibits) return [];
    if (wording) return scan.items;
    const pages = new Set<number>();
    function firstOnPage(piece: Piece) {
      const { at } = piece;
      if (at.kind !== 'pptx' || pages.has(at.page)) return false;
      pages.add(at.page);
      return true;
    }
    return mode === 'Checks'
      ? data.findings
      : pieces
          .filter(
            (p) =>
              p.text.trim() &&
              (p.at.kind !== 'docx' || !!p.text.replaceAll('\ufffc', '').trim()) &&
              ((mode === 'All' && p.at.kind !== 'speakerNote') ||
                (mode === 'Speaker notes' && p.at.kind === 'speakerNote') ||
                (mode === 'Outline' && heading(p)) ||
                (mode === 'Formulas' && p.at.kind === 'xlsx' && p.at.formula) ||
                (mode === 'Slide titles' && firstOnPage(p))),
          )
          .map((piece) => ({ piece, message: '', detail: '' }));
  }, [mode, pieces, data, wording, scan.items, exhibits]);
  const search = useMemo(() => navigationSearch(candidates), [candidates]);
  const items = useMemo(() => search(query), [search, query]);
  const count = citations ? links.length : exhibits ? figures.length : items.length;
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
            ? ['Outline', 'Citations', 'Figures and tables', 'Checks', 'Wording']
            : format === 'xlsx'
              ? ['Formulas']
              : format === 'pptx'
                ? ['Slide titles', ...(hasNotes ? ['Speaker notes'] : []), 'Wording']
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
        {(mode !== 'Checks' || !!query.trim()) && <small>{count}</small>}
      </div>
      {data.partial && (citations || mode === 'Checks') && (
        <p className="os-warning">
          {t('The citation index is partial. Check the remaining entries in the document.')}
        </p>
      )}
      {objects && (
        <>
          <p className="os-info">
            {t(
              'Match mentions to numbered captions below figures or above tables. Reviews include caption text only.',
            )}
          </p>
          {objects.partial && (
            <p className="os-warning">
              {t('Only part of the document was indexed. Check remaining captions in the file.')}
            </p>
          )}
          {figures.slice(0, limit).map((link) => (
            <CitationLink
              key={link.key}
              link={link}
              locate={locate}
              add={add}
              fromPaper={fromPaper}
              partial={objects.partial}
            />
          ))}
        </>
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
      {mode === 'Outline' && items.length > 0 && (
        <small>
          {t('Section text includes subsections. Select headings and table cells separately.')}
        </small>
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
      {wording && <WordingNote pending={scan.pending} skipped={scan.skipped} />}
      {mode === 'Speaker notes' && (
        <small>
          {t(
            'Click a note number to show its slide. Only notes you add as references are included in a review.',
          )}
        </small>
      )}
      {!scan.pending && (format === 'pdf' || !!query.trim()) && !count && (
        <p className="os-info">{t(pieces.length ? 'No matches' : 'No readable text')}</p>
      )}
      {items.length > 1 &&
        items.length <= 24 &&
        query.trim() &&
        !items.some(({ piece }) => piece.contents) && (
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
      {items.slice(0, limit).map((item, i) => {
        const { piece, message, detail } = item;
        const prose = heading(piece) ? section(pieces, piece, indices?.get(piece)) : undefined;
        const target = piece.contents?.target
          ? wordParagraph(pieces, piece.contents.target)
          : undefined;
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
              {piece.contents && <small>{t('Automatic contents')}</small>}
              {message && (
                <strong className="os-warning">
                  {t(message)} {detail}
                </strong>
              )}
            </div>
            <p>
              <WordingText text={piece.text} hint={item.highlight} />
            </p>
            {piece.display && (
              <small>
                {t('Displayed value')} · {piece.display}
              </small>
            )}
            <div className="os-line">
              {target && (
                <button className="os-link" onClick={() => locate(target)}>
                  {t('Go to heading')} · {target.label}
                </button>
              )}
              {!piece.readOnly && !piece.contents && (
                <button onClick={() => add([select(piece)], true)}>
                  <PencilLine size={13} />
                  {t('Revise')}
                </button>
              )}
              {!piece.contents && (
                <button onClick={() => add([{ ...select(piece), editable: false }])}>
                  <BookOpen size={13} />
                  {t('Reference')}
                </button>
              )}
              {!!prose?.length && (
                <button
                  onClick={() =>
                    add(
                      prose.map((p) => select(p)),
                      true,
                    )
                  }
                >
                  {t('Section text')} · {prose.length}
                </button>
              )}
              {chosen && <small>✓</small>}
            </div>
          </article>
        );
      })}
      {!scan.pending && mode !== 'Checks' && format !== 'pdf' && !query.trim() && !count && (
        <p className="os-info">{t('No matches in this view')}</p>
      )}
      {count > limit && (
        <button className="os-link" onClick={() => setLimit(limit + 45)}>
          {t('Read more')}
        </button>
      )}
    </>
  );
}
