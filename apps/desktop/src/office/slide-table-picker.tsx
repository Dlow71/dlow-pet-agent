import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WordTables } from '../../../../packages/capabilities/src/word-tables';
import { processFile } from './jobs';
import {
  checkChart,
  chooseWordTable,
  pastedTable,
  toggleCell,
  type TableChoice,
  type SheetRange,
} from './slide-tables';

type Props = {
  documentName: string;
  range?: SheetRange;
  paper?: Uint8Array;
  choice?: TableChoice;
  hasPoints: boolean;
  movePoints: () => void;
  update: (choice?: TableChoice) => void;
};
const modes = {
  table: 'Table',
  column: 'Column chart',
  bar: 'Bar chart',
  line: 'Line chart',
} as const;
const tables = new WeakMap<Uint8Array, WordTables>();

export function SlideTablePicker({
  documentName,
  range,
  paper,
  choice,
  hasPoints,
  movePoints,
  update,
}: Props) {
  const { t } = useTranslation();
  const [gallery, show] = useState<WordTables>();
  const [paste, enter] = useState<string>();
  const [message, report] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => request.current?.abort(), [paper]);

  function reset() {
    request.current?.abort();
    report('');
    enter(undefined);
    show(undefined);
    setBusy(false);
  }

  async function browse() {
    if (!paper) return;
    reset();
    const cached = tables.get(paper);
    if (cached) return show(cached);
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const result = await processFile(
        { name: 'paper.docx', bytes: paper, tables: true },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!result.tables) throw new Error();
      tables.set(paper, result.tables);
      show(result.tables);
    } catch {
      if (!controller.signal.aborted) report('Cannot read the document tables');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function attach(value?: TableChoice) {
    reset();
    update(value);
  }
  return (
    <details className="os-table-choice" open={choice ? true : undefined}>
      <summary>
        {choice
          ? t(choice.chart ? modes[choice.chart] : 'Slide table') +
            ' · ' +
            t('{{rows}} rows × {{cols}} columns', {
              rows: choice.rows.length,
              cols: choice.columns.length,
            })
          : t('Add a table or chart')}
      </summary>
      <div className="os-figure-body">
        {choice ? (
          <TableGrid choice={choice} update={attach} />
        ) : hasPoints ? (
          <>
            <small>{t('Move supporting points to notes before adding a table.')}</small>
            <button onClick={movePoints}>{t('Move points to notes')}</button>
          </>
        ) : (
          <>
            <small>
              {t(
                'Create an editable table or chart with Auto layout. The selected cells go into PowerPoint and the source into speaker notes.',
              )}
            </small>
            <div className="os-line">
              {range && (
                <button onClick={() => attach(range.table)}>{t('From selected cells')}</button>
              )}
              {paper && (
                <button disabled={busy} onClick={() => void browse()}>
                  {t(busy ? 'Reading tables…' : 'Tables in this Word file')}
                </button>
              )}
              <button
                onClick={() => {
                  reset();
                  enter('');
                }}
              >
                {t('Paste cells')}
              </button>
            </div>
            {gallery && (
              <>
                {gallery.items.length === 0 ? (
                  <small>
                    {t(
                      'No simple tables found. Copy a range including the header, then paste the cells here.',
                    )}
                  </small>
                ) : (
                  <>
                    {gallery.skipped && (
                      <small>
                        {t(
                          'Some tables were skipped. For merged cells, formulas or complex formatting, paste the displayed values.',
                        )}
                      </small>
                    )}
                    <div className="os-table-list">
                      {gallery.items.map((item) => (
                        <button
                          key={item.paragraph}
                          onClick={() => attach(chooseWordTable(item, documentName))}
                        >
                          <span>{item.caption || item.rows[0].slice(0, 3).join(' · ')}</span>
                          <small>
                            ¶ {item.paragraph} ·{' '}
                            {t('{{rows}} rows × {{cols}} columns', {
                              rows: item.rows.length - 1,
                              cols: item.rows[0].length,
                            })}
                          </small>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
            {paste !== undefined && (
              <>
                <textarea
                  rows={3}
                  aria-label={t('Paste cells')}
                  value={paste}
                  placeholder={t('Paste a range from Excel, including the header row.')}
                  onChange={(e) => {
                    enter(e.target.value);
                    report('');
                  }}
                />
                <button
                  disabled={!paste}
                  onClick={() => {
                    const result = pastedTable(paste);
                    if (result) attach(result);
                    else
                      report(
                        'Paste a header and 1–100 rows of single-line cells in 2–24 tab-separated columns.',
                      );
                  }}
                >
                  {t('Use pasted cells')}
                </button>
              </>
            )}
            {message && (
              <small className="os-warning" role="status">
                {t(message)}
              </small>
            )}
          </>
        )}
      </div>
    </details>
  );
}

function TableGrid({ choice, update }: { choice: TableChoice; update: Props['update'] }) {
  const { t } = useTranslation();
  const { data, source, rows, columns, highlight } = choice;
  const rowName = (n: number) => t('Data row {{n}}', { n });
  const clipped = (s: string) =>
    Array.from(s).slice(0, 28).join('') + (Array.from(s).length > 28 ? '…' : '');
  return (
    <>
      {choice.pasted ? (
        <label>
          {t('Table source')} <small>{t('Optional')}</small>
          <input
            type="text"
            maxLength={180}
            placeholder={t('Workbook, sheet and range')}
            value={source}
            onChange={(e) => update({ ...choice, source: e.target.value })}
          />
        </label>
      ) : (
        <small>{source}</small>
      )}
      <TableRange choice={choice} update={update} />
      {!choice.chart && (
        <label>
          {t('Emphasize a row')}
          <select
            className="os-select"
            aria-label={t('Emphasize a row')}
            value={highlight ?? ''}
            onChange={(e) => update({ ...choice, highlight: Number(e.target.value) || undefined })}
          >
            <option value="">{t('No emphasis')}</option>
            {rows.map((r) => (
              <option key={r} value={r}>
                {rowName(r)} · {clipped(data[r][columns[0]] || '')}
              </option>
            ))}
          </select>
        </label>
      )}
      <button className="os-link" onClick={() => update()}>
        {t(choice.chart ? 'Remove chart' : 'Remove table')}
      </button>
    </>
  );
}

export function TableRange({
  choice,
  update,
  expanded = false,
}: {
  choice: TableChoice;
  update: (value: TableChoice) => void;
  expanded?: boolean;
}) {
  const { t } = useTranslation();
  const { data, rows, columns } = choice;
  const rowName = (n: number) => t('Data row {{n}}', { n });
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const grid = scroller.current;
    if (!grid) return;
    // Resizing a split view must not put the active cell under a pinned header.
    const observer = new ResizeObserver(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== grid && grid.contains(active))
        (active.closest('label') ?? active).scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    observer.observe(grid);
    return () => observer.disconnect();
  }, []);
  const limit = choice.chart ? 24 : 7;
  const check = checkChart(choice);
  const invalid =
    check?.problem && check.r !== undefined && check.c !== undefined
      ? { row: check.r === 0 ? 0 : rows[check.r - 1], col: columns[check.c] }
      : undefined;

  return (
    <>
      <div className="os-chart-modes" role="group" aria-label={t('Show as')}>
        {(Object.keys(modes) as (keyof typeof modes)[]).map((mode) => (
          <button
            key={mode}
            aria-pressed={mode === (choice.chart ?? 'table')}
            onClick={() => update({ ...choice, chart: mode === 'table' ? undefined : mode })}
          >
            {t(modes[mode])}
          </button>
        ))}
      </div>
      <small>
        {t(
          choice.chart
            ? 'Choose 2–24 data rows and 2–6 columns for a chart.'
            : 'Choose 1–7 data rows and 2–6 columns.',
        )}
      </small>
      {expanded && !choice.chart && data.length > 8 && (
        <small>{t('Choose a chart to compare up to 24 rows.')}</small>
      )}
      {choice.chart && (
        <small>
          {columns.length ? t('Categories · {{name}}', { name: data[0][columns[0]] }) + ' · ' : ''}
          {t('Use the same unit for all other columns. A comma groups thousands.')}
        </small>
      )}
      {(data.length > 8 || data[0].length > 6) && (
        <div className="os-line os-table-tools">
          {data.length <= limit + 1 && rows.length !== data.length - 1 && (
            <button onClick={() => update({ ...choice, rows: data.slice(1).map((_, i) => i + 1) })}>
              {t('All data rows')}
            </button>
          )}
          {!!rows.length && (
            <button onClick={() => update({ ...choice, rows: [], highlight: undefined })}>
              {t('Clear rows')}
            </button>
          )}
          {!!columns.length && (
            <button onClick={() => update({ ...choice, columns: [] })}>{t('Clear columns')}</button>
          )}
        </div>
      )}
      <div
        ref={scroller}
        className="os-grid-scroll"
        role="region"
        aria-label={t('Select rows and columns')}
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">#</th>
              {data[0].map((value, c) => (
                <th
                  scope="col"
                  key={c}
                  data-chosen={columns.includes(c)}
                  data-problem={invalid?.row === 0 && invalid.col === c}
                  tabIndex={invalid?.row === 0 && invalid.col === c ? -1 : undefined}
                >
                  <label title={value}>
                    <input
                      type="checkbox"
                      aria-label={t('Column {{n}} · {{name}}', { n: c + 1, name: value })}
                      checked={columns.includes(c)}
                      disabled={!columns.includes(c) && columns.length >= 6}
                      onChange={() => update(toggleCell(choice, 'columns', c))}
                    />
                    {value}
                  </label>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.slice(1).map((row, i) => {
              const r = i + 1,
                picked = rows.includes(r);
              return (
                <tr key={r}>
                  <th scope="row" data-chosen={picked}>
                    <label>
                      <input
                        type="checkbox"
                        aria-label={rowName(r)}
                        checked={picked}
                        disabled={!picked && rows.length >= limit}
                        onChange={() => update(toggleCell(choice, 'rows', r))}
                      />
                      {r}
                    </label>
                  </th>
                  {row.map((cell, c) => (
                    <td
                      key={c}
                      data-chosen={picked && columns.includes(c)}
                      tabIndex={invalid?.row === r && invalid.col === c ? -1 : undefined}
                      data-problem={invalid?.row === r && invalid.col === c}
                      title={cell}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <small aria-live="polite">
        {t('Selected {{rows}} of {{allRows}} rows and {{cols}} of {{allCols}} columns', {
          rows: rows.length,
          allRows: data.length - 1,
          cols: columns.length,
          allCols: data[0].length,
        })}
      </small>
      {invalid && (
        <small className="os-warning" role="status">
          {invalid.row === 0 ? t('Column heading') : rowName(invalid.row)} · {data[0][invalid.col]}{' '}
          · {t('Check this value')}
        </small>
      )}
    </>
  );
}
