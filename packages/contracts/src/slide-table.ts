import { chartFromRows, type ChartKind } from './slide-chart';
import { designSpecs, type OfficeDesign } from './office-design';
import { ems, type Rect } from './slide-type';

export type SlideTable = { rows: (string | number)[][]; highlightRow?: number };
export type PlacedTable = SlideTable & { index: number; source: string; chart?: ChartKind };
const line = (s: unknown, max: number): s is string =>
  typeof s === 'string' && s.length <= max && !/[\p{Cc}\u2028\u2029\uFFFE\uFFFF\p{Cs}]/u.test(s);

export function validSlideTable(value: unknown, chart?: ChartKind): value is SlideTable {
  if (!value || typeof value !== 'object') return false;
  const { rows, highlightRow } = value as SlideTable;
  return (
    Array.isArray(rows) &&
    rows.length >= 2 &&
    rows.length <= (chart === undefined ? 8 : 25) &&
    Array.isArray(rows[0]) &&
    rows[0].length >= 2 &&
    rows[0].length <= 6 &&
    Array.from(rows).every(
      (row, i) =>
        Array.isArray(row) &&
        row.length === rows[0].length &&
        Array.from(row).every((cell) =>
          typeof cell === 'number'
            ? Number.isFinite(cell)
            : line(cell, 80) && (i > 0 || !!cell.trim()),
        ),
    ) &&
    (chart === undefined || (highlightRow === undefined && !!chartFromRows(rows, chart).chart)) &&
    (highlightRow === undefined ||
      (Number.isInteger(highlightRow) && highlightRow >= 1 && highlightRow < rows.length))
  );
}

// A table is an explicit local attachment. Only the displayed cells and
// their provenance cross the boundary, never the original worksheet.
export function defenseTables(value: unknown, count: number): PlacedTable[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 12 ||
    value.length > count
  )
    throw new Error('Invalid slide tables');
  const seen = new Set<number>();
  return Array.from(value, (item: PlacedTable) => {
    if (
      !validSlideTable(item, item?.chart) ||
      !line(item.source, 520) ||
      !item.source.trim() ||
      !Number.isInteger(item.index) ||
      item.index < 0 ||
      item.index >= count ||
      seen.has(item.index)
    )
      throw new Error('Invalid slide tables');
    const { index, source, rows, highlightRow, chart } = item;
    seen.add(index);
    return {
      index,
      source,
      rows: rows.map((row) => Array.from(row)),
      highlightRow,
      ...(chart ? { chart } : {}),
    };
  });
}

export type SlideTableBlock = Rect & {
  kind: 'table';
  widths: number[];
  rowH: number;
  rows: {
    cells: string[];
    size: number;
    bold: boolean;
    color: string;
    fill: string;
    rule: string;
  }[];
};

// Keep preview and export on one grid. Allow for wide lining digits in
// CJK fonts even if this particular slide only contains Latin characters.
function cellWidth(value: number | string) {
  let width = 0;
  for (const c of String(value)) width += /[0-9]/.test(c) ? 0.7 : /[.,: ]/.test(c) ? 0.4 : ems(c);
  return width;
}
export function layoutTable(
  area: Rect,
  table: SlideTable,
  design: OfficeDesign,
): SlideTableBlock | undefined {
  if (!validSlideTable(table)) return;
  const { rows, highlightRow } = table;
  const colors = designSpecs[design];
  const rowH = Math.min(64, area.h / rows.length);
  const height = rowH * rows.length;
  const widths = rows[0].map((_, i) => Math.max(2.8, ...rows.map((row) => cellWidth(row[i]))));
  const total = widths.reduce((sum, n) => sum + n, 0);
  const padding = 24;
  const unit = (area.w - padding * widths.length) / total;
  const size = Math.floor(Math.min(21, (rowH - 6) / 1.42, unit / 1.13));
  if (size < 15) return;
  return {
    kind: 'table',
    ...area,
    y: area.y + (area.h - height) / 2,
    h: height,
    rowH,
    widths: widths.map((n) => padding + n * unit),
    rows: rows.map((row, r) => {
      const header = r === 0,
        highlight = r === highlightRow;
      return {
        cells: row.map(String),
        size: header ? Math.max(15, size - 2) : size,
        bold: header || highlight,
        color: header ? 'FFFFFF' : highlight ? colors.accent : colors.ink,
        fill: header ? colors.ink : highlight ? colors.tint : colors.paper,
        rule: header ? colors.ink : colors.rule,
      };
    }),
  };
}
