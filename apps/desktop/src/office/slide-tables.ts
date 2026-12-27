import { chartFromRows, type ChartKind } from '../../../../packages/contracts/src/slide-chart';
import { coordinate, cellName } from '../../../../packages/contracts/src/workbook';
import type { Piece, Slice } from './document';
import type { WordTable } from '../../../../packages/capabilities/src/word-tables';
import type { PlacedTable, SlideTable } from '../../../../packages/contracts/src/slide-table';

export type TableChoice = {
  data: string[][];
  source: string;
  pasted: boolean;
  caption?: string;
  chart?: ChartKind;
  /** Source indices. Row zero is always the header. */
  rows: number[];
  columns: number[];
  highlight?: number;
};

function initial(data: string[][], source: string, pasted: boolean): TableChoice {
  // Do not silently truncate the evidence. For large tables leave the
  // oversized dimension unselected until the user picks a subset.
  return {
    data,
    source,
    pasted,
    rows: data.length <= 8 ? data.slice(1).map((_, i) => i + 1) : [],
    columns: data[0].length <= 6 ? data[0].map((_, i) => i) : [],
  };
}
const singleLine = (s: string) => s.replace(/[\p{Cc}\u2028\u2029\uFFFE\uFFFF\p{Cs}]/gu, ' ').trim();
export function wordSource(name: string, item: { caption: string; paragraph: number }) {
  const file = singleLine(name.slice(-150));
  return [file, item.caption, '¶ ' + item.paragraph].filter(Boolean).join(' · ');
}
export function chooseWordTable(table: WordTable, name: string) {
  return { ...initial(table.rows, wordSource(name, table), false), caption: table.caption };
}

// Read displayed values from a rectangular tab-separated range. A formula,
// URL, leading zero, unit or date stays literal text and is never evaluated.
export function pastedTable(text: string) {
  if (text.length > 140000) return;
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length < 2 || lines.length > 101) return;
  const data: string[][] = [];
  for (const line of lines) {
    const row = line.split('\t');
    if (row.length < 2 || row.length > 24 || (data.length && row.length !== data[0].length)) return;
    for (let c = 0; c < row.length; c++) {
      const part = row[c];
      if (part.length > 512 || /[\p{Cc}\u2028\u2029\uFFFE\uFFFF\p{Cs}]/u.test(part)) return;
      // Excel quotes cells containing double quotes. Reject quoted
      // multiline values instead of misaligning all subsequent rows.
      if (part.startsWith('"')) {
        if (!/^"(?:[^"]|"")*"$/.test(part)) return;
        row[c] = part.slice(1, -1).replace(/""/g, '"');
      }
      if (!data.length && !row[c].trim()) return;
    }
    data.push(row);
  }
  return initial(data, '', true);
}

export function toggleCell(choice: TableChoice, axis: 'rows' | 'columns', n: number): TableChoice {
  const current = choice[axis];
  const on = current.includes(n);
  if (!on && current.length >= (axis === 'rows' ? (choice.chart ? 24 : 7) : 6)) return choice;
  const selected = on ? current.filter((i) => i !== n) : [...current, n].sort((x, y) => x - y);
  return {
    ...choice,
    [axis]: selected,
    ...(axis === 'rows' && on && choice.highlight === n ? { highlight: undefined } : {}),
  };
}
export function selectedTable(choice: TableChoice): SlideTable {
  const { data, rows, columns, highlight } = choice;
  return {
    rows: [0, ...rows].map((r) => columns.map((c) => data[r][c])),
    highlightRow: choice.chart || highlight === undefined ? undefined : rows.indexOf(highlight) + 1,
  };
}
export function checkChart(choice: TableChoice) {
  return choice.chart ? chartFromRows(selectedTable(choice).rows, choice.chart) : undefined;
}
// Limit long row lists while keeping the original data coordinates.
function ranges(ids: number[]) {
  const parts: string[] = [];
  for (let start = 0; start < ids.length;) {
    let end = start;
    while (end + 1 < ids.length && ids[end + 1] === ids[end] + 1) end++;
    if (end - start >= 2) parts.push(ids[start] + '–' + ids[end]);
    else parts.push(...ids.slice(start, end + 1).map(String));
    start = end + 1;
  }
  return parts.join(', ');
}
export function placedTable(choice: TableChoice, index: number, zh: boolean): PlacedTable {
  const { rows, columns, data } = choice;
  const source = singleLine(choice.source) || (zh ? '粘贴的单元格' : 'Pasted cells');
  const rowsLabel = (zh ? '数据行 ' : 'Data rows ') + ranges(rows) + ' / ' + (data.length - 1);
  const colsLabel =
    (zh ? '列 ' : 'Columns ') + columns.map((c) => c + 1).join(', ') + ' / ' + data[0].length;
  return {
    index,
    ...selectedTable(choice),
    ...(choice.chart ? { chart: choice.chart } : {}),
    source: [source, rowsLabel, colsLabel].join(' · '),
  };
}

export type SheetRange = { source: Slice; title: string; table: TableChoice };

// Build one local source from the exact selected cells. Do not fill gaps
// by reading the rest of the worksheet. No formula text enters the deck.
export function selectedRange(
  name: string,
  scope: Slice[],
  pieces: Piece[],
): SheetRange | undefined {
  if (scope.length < 4 || scope.length > 80) return;
  const wanted = new Map(scope.map((s) => [s.key, s]));
  const cells = new Map<string, string>();
  let top = Infinity,
    left = Infinity,
    right = -1,
    bottom = -1;
  let sheet = '',
    tab: number | undefined;
  for (const piece of pieces) {
    const s = wanted.get(piece.key);
    if (!s) continue;
    const { at, label, text, display } = piece;
    if (
      at.kind !== 'xlsx' ||
      s.external ||
      s.incompleteRange ||
      s.styleOnly ||
      s.comparison ||
      s.offset !== 0 ||
      s.text !== text ||
      piece.readOnly ||
      at.error ||
      (tab !== undefined && tab !== at.tab) ||
      !/^([A-Z]{1,3})([1-9]\d{0,6})$/.test(at.cell) ||
      (at.formula && !display)
    )
      return;
    const value = display ?? text;
    if (!value.trim() || value.length > 512 || /[\p{Cc}\u2028\u2029]/u.test(value)) return;
    const { row, col } = coordinate(at.cell);
    tab = at.tab;
    sheet = label.slice(0, -at.cell.length - 1);
    top = Math.min(top, row);
    left = Math.min(left, col);
    right = Math.max(right, col);
    bottom = Math.max(bottom, row);
    cells.set(at.cell, value);
  }
  const height = bottom - top + 1,
    width = right - left + 1;
  if (
    !sheet ||
    cells.size !== scope.length ||
    height < 2 ||
    width < 2 ||
    width > 24 ||
    width * height !== scope.length
  )
    return;
  const data = Array.from({ length: height }, (_, r) =>
    Array.from({ length: width }, (_, c) => cells.get(cellName(top + r, left + c))!),
  );
  const label = sheet + '!' + cellName(top, left) + ':' + cellName(bottom, right);
  const source: Slice = {
    label,
    text: data.map((r) => r.join(' · ')).join('\n'),
    key: 'range:' + label,
    offset: 0,
    editable: false,
  };
  return {
    source,
    title: sheet,
    table: initial(data, singleLine(name.slice(-150)) + ' · ' + label, false),
  };
}
