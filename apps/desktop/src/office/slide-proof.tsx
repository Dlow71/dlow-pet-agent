import { useState } from 'react';
import { checkChart, selectedTable, type TableChoice } from './slide-tables';
import { TableRange } from './slide-table-picker';
import { ChartProof } from './slide-chart-proof';
import { ChevronLeft, ChevronRight, PencilLine } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DraftSlide as DefenseSlide } from './defense-draft';
import type { SlidePlan } from '../../../../packages/contracts/src/slide-layout';
import type { Proof } from './defense-draft';

const serif = 'Georgia, "Songti SC", "宋体-简", SimSun, "Noto Serif CJK SC", serif';
const sans = 'Arial, "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';

// Native PowerPoint may choose a different font on the recipient's computer.
// The preview shares the exporter's rectangles, line budgets and type scale.
export function SlideProof({
  plan,
  plot,
  title,
  picture,
}: {
  plan: SlidePlan;
  plot?: Proof['plot'];
  title: string;
  picture?: DefenseSlide['picture'];
}) {
  return (
    <svg viewBox="0 0 960 540" role="img" aria-label={title} className="os-slide-proof">
      <rect width={960} height={540} fill={'#' + plan.paper} />
      {plan.elements.map((el, i) => {
        if (el.kind === 'rule')
          return (
            <line
              key={i}
              x1={el.x}
              x2={el.x + el.w}
              y1={el.y}
              y2={el.y + el.h}
              stroke={'#' + el.color}
              strokeWidth={el.stroke}
            />
          );
        if (el.kind === 'table')
          return (
            <g key={i} fontFamily={sans} transform={`translate(${el.x} ${el.y})`}>
              {el.rows.map((row, r) => (
                <g
                  key={r}
                  transform={`translate(0 ${r * el.rowH})`}
                  fontSize={row.size}
                  fontWeight={row.bold ? 700 : 400}
                  fill={'#' + row.color}
                >
                  <rect width={el.w} height={el.rowH} fill={'#' + row.fill} />
                  <line
                    y1={el.rowH}
                    x2={el.w}
                    y2={el.rowH}
                    stroke={'#' + row.rule}
                    strokeWidth={0.8}
                  />
                  {row.cells.map((cell, c) => (
                    <text
                      key={c}
                      x={
                        c
                          ? el.widths.slice(0, c).reduce((sum, n) => sum + n, 0) + el.widths[c] / 2
                          : 8.64
                      }
                      y={el.rowH / 2 + row.size * 0.35}
                      textAnchor={c ? 'middle' : 'start'}
                      xmlSpace="preserve"
                    >
                      {cell}
                    </text>
                  ))}
                </g>
              ))}
            </g>
          );
        if (el.kind === 'media' && plot)
          return <ChartProof key={i} plot={plot} area={el} font={sans} />;
        if (el.kind === 'media' && picture)
          return (
            <image
              key={i}
              x={el.x}
              y={el.y}
              width={el.w}
              height={el.h}
              preserveAspectRatio="xMidYMid meet"
              href={`data:image/${picture.type};base64,${picture.data}`}
            >
              <title>{picture.alt}</title>
            </image>
          );
        if (el.kind !== 'text') return null;
        const anchor = el.align === 'right' ? 'end' : el.align === 'center' ? 'middle' : 'start';
        const x = el.x + (anchor === 'end' ? el.w : anchor === 'middle' ? el.w / 2 : 0);
        const lineHeight = 1.23 * el.size;
        const y = el.y + el.h / 2 + el.size * 0.35 - (lineHeight * (el.lines.length - 1)) / 2;
        return (
          <text
            key={i}
            fill={'#' + el.color}
            fontWeight={el.bold ? 700 : 400}
            fontFamily={el.serif ? serif : sans}
            fontSize={el.size}
            textAnchor={anchor}
            xmlSpace="preserve"
          >
            {el.lines.map((line, j) => (
              <tspan key={j} x={x} y={y + j * lineHeight}>
                {line}
              </tspan>
            ))}
          </text>
        );
      })}
    </svg>
  );
}

// When a choice cannot be plotted, keep the actual evidence in view.
// Never draw the last valid chart under a newer title or selection.
function SlideIssue({
  page,
  problem,
  edit,
}: {
  page: DefenseSlide;
  problem?: string;
  edit: () => void;
}) {
  const { t } = useTranslation();
  const choice = page.table;
  const fit = choice && checkChart(choice);
  const bad =
    fit?.problem && fit.r !== undefined && fit.c !== undefined ? { r: fit.r, c: fit.c } : undefined;
  const rows = choice && choice.columns.length ? selectedTable(choice).rows : [];
  const first = bad ? Math.max(1, Math.min(bad.r - 1, rows.length - 3)) : 1;
  return (
    <section className="os-slide-issue" aria-label={t('Check slide')}>
      <div>
        <small>{t('Check slide')}</small>
        {!!page.title.trim() && <strong>{page.title}</strong>}
        <p>{t(problem ?? 'Invalid slide outline')}</p>
      </div>
      {choice && rows.length > 1 && (
        <div className="os-issue-cells">
          <table>
            <thead>
              <tr>
                <th scope="col">#</th>
                {rows[0].map((s, c) => (
                  <th key={c} scope="col" data-problem={bad?.r === 0 && bad.c === c}>
                    {s}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(first, first + 3).map((values, i) => (
                <tr key={i}>
                  <th scope="row">{choice.rows[first + i - 1]}</th>
                  {values.map((s, c) => (
                    <td key={c} data-problem={bad?.r === first + i && bad.c === c}>
                      {s !== '' ? s : t('Empty cell')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <button onClick={edit}>
        {t(choice ? 'Review selected cells' : 'Return to slide editor')}
      </button>
    </section>
  );
}

export function SlideStage({
  page,
  proof,
  index,
  total,
  move,
  updateTable,
  edit,
}: {
  page: DefenseSlide;
  proof: Proof;
  index: number;
  total: number;
  move: (n: number) => void;
  updateTable: (choice: TableChoice) => void;
  edit: () => void;
}) {
  const { t } = useTranslation();
  const [picker, setPicker] = useState<{ data: string[][]; index: number; open: boolean }>();
  const table = page.table;
  // The narrow rail can only show a few columns. Offer the entire sheet
  // while the selection is incomplete, retaining focus if the user is
  // changing it here. Rail edits can still update the live proof directly.
  const grid =
    table &&
    (picker?.index === index && picker.data === table.data
      ? picker.open
      : !table.rows.length || table.columns.length < 2);
  const toggle = (open: boolean) => {
    if (table) setPicker({ data: table.data, index, open });
  };
  const slide = proof.plan && (
    <SlideProof plan={proof.plan} plot={proof.plot} title={page.title} picture={page.picture} />
  );
  const atStart = index === 0,
    atEnd = index === total - 1;
  return (
    <section
      className="os-stage"
      tabIndex={0}
      aria-label={t('Slide preview')}
      onKeyDown={(e) => {
        if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.nativeEvent.isComposing) return;
        const key = e.key;
        if (grid && key === 'Escape') {
          toggle(false);
          e.currentTarget.focus();
        } else if (grid && (e.target as HTMLElement).closest('.os-stage-grid')) return;
        else if (key === 'ArrowLeft' && !atStart) move(index - 1);
        else if (key === 'ArrowRight' && !atEnd) move(index + 1);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="os-line os-stage-nav">
        <button
          title={t('Previous slide')}
          aria-label={t('Previous slide')}
          disabled={atStart}
          onClick={() => move(index - 1)}
        >
          <ChevronLeft size={16} />
        </button>
        <span aria-live="polite">
          {index + 1} / {total}
        </span>
        <button
          title={t('Next slide')}
          aria-label={t('Next slide')}
          disabled={atEnd}
          onClick={() => move(index + 1)}
        >
          <ChevronRight size={16} />
        </button>
        <span className="os-space" />
        {table && (
          <button aria-pressed={!!grid} onClick={() => toggle(!grid)}>
            {t(grid ? 'Show slide' : 'Choose cells')}
          </button>
        )}
        <button onClick={edit}>
          <PencilLine size={14} />
          {t('Edit slide')}
        </button>
      </div>
      <div className="os-stage-slide">
        {grid && table ? (
          <div className="os-stage-grid" data-short={table.data.length <= 6}>
            <strong>{t('Check the column headings and row numbers to include them.')}</strong>
            <TableRange
              expanded
              choice={table}
              update={(next) => {
                toggle(true);
                updateTable(next);
              }}
            />
            {table.data.length <= 6 && slide && (
              <button
                className="os-grid-proof"
                aria-label={t('Enlarge preview')}
                onClick={(e) => {
                  e.currentTarget.closest<HTMLElement>('.os-stage')?.focus({ preventScroll: true });
                  toggle(false);
                }}
              >
                {slide}
              </button>
            )}
          </div>
        ) : (
          (slide ?? <SlideIssue page={page} problem={proof.problem} edit={edit} />)
        )}
      </div>
      <div className="os-stage-notes">
        {grid && table ? (
          <small>{table.source || t('Paste cells')}</small>
        ) : (
          <small>{t('Layout preview. Installed fonts can affect line breaks.')}</small>
        )}
        {!grid && !!page.notes.trim() && (
          <details>
            <summary>{t('Speaker notes')}</summary>
            <p key={index}>{page.notes}</p>
          </details>
        )}
      </div>
    </section>
  );
}
