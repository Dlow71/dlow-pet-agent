import type { Worksheet, CellValue } from 'exceljs';
import { zipSync } from 'fflate';
import { designSpecs, type OfficeDesign } from '../../contracts/src/office-design';
import { validateCell } from '../../contracts/src/workbook';
import { readOfficeArchive } from './office-archive';
import { cacheNewFormulas } from './workbook';
import { officeFont, hasHan } from './office-fonts';

const patterns = {
  auto: 'General',
  integer: '#,##0',
  decimal: '#,##0.00',
  percent: '0.00%',
};
type NumberFormat = keyof typeof patterns;
export type SheetValue = number | string | boolean | { expression: string };
export type SheetContent = {
  name: string;
  rows: SheetValue[][];
  formats?: NumberFormat[];
  freezeFirstColumn?: boolean;
  filter?: boolean;
  summaryRow?: boolean;
};
type Spreadsheet = {
  title: string;
  rows?: SheetValue[][];
  sheetName?: string;
  sheets?: SheetContent[];
};

function inspectSheets({ rows, sheetName, sheets }: Spreadsheet) {
  if (sheets !== undefined && (rows !== undefined || sheetName !== undefined))
    throw new Error('Choose either rows with an optional sheetName or a sheets list');
  const tabs = sheets === undefined ? [{ name: sheetName || 'Sheet1', rows: rows ?? [] }] : sheets;
  if (!Array.isArray(tabs) || tabs.length < 1 || tabs.length > 12)
    throw new Error('Use 1–12 worksheets');
  let cells = 0,
    formulas = 0,
    bytes = 0;
  const names = new Set<string>();
  for (const tab of tabs) {
    const name = tab?.name;
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name !== name.trim() ||
      name.length > 31 ||
      /[\[\]:*?/\\\p{Cc}\p{Cs}\uFFFE\uFFFF]|^'|'$|^History$/iu.test(name)
    )
      throw new Error('Give each worksheet a valid name of 1–31 characters');
    const canonical = name.normalize('NFC').toUpperCase();
    if (names.has(canonical)) throw new Error('Use distinct worksheet names');
    names.add(canonical);
    if (
      (tab.summaryRow !== undefined && typeof tab.summaryRow !== 'boolean') ||
      (tab.filter !== undefined && typeof tab.filter !== 'boolean') ||
      (tab.freezeFirstColumn !== undefined && typeof tab.freezeFirstColumn !== 'boolean')
    )
      throw new Error('Invalid worksheet options');
    if (!Array.isArray(tab.rows) || tab.rows.length > 1000)
      throw new Error('Use at most 1000 rows per worksheet');
    let columns = 0;
    for (const row of tab.rows) {
      if (!Array.isArray(row) || row.length > 100 || (cells += row.length) > 10000)
        throw new Error('Use at most 10000 cells in total and 100 columns per worksheet');
      columns = Math.max(columns, row.length);
      for (const value of row) {
        if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean')
          continue;
        const text =
          typeof value === 'string'
            ? value
            : typeof value === 'object' && value
              ? value.expression
              : undefined;
        if (
          typeof text !== 'string' ||
          text.length > 10000 ||
          /[^\P{Cc}\t\n\r]|[\uFFFE\uFFFF\p{Cs}]/u.test(text)
        )
          throw new Error('Unsupported cell value');
        bytes += Buffer.byteLength(text);
        if (bytes > 4 * 1024 * 1024) throw new Error('Use at most 4 MiB of worksheet text');
        if (typeof value !== 'string') {
          if (Array.isArray(value) || Object.keys(value).length !== 1)
            throw new Error('Invalid formula cell');
          validateCell(text, true);
          if (++formulas > 1000) throw new Error('Use at most 1000 formulas');
        }
      }
    }
    if (
      tab.formats !== undefined &&
      (!Array.isArray(tab.formats) ||
        tab.formats.length > columns ||
        tab.formats.some((f) => typeof f !== 'string' || !Object.hasOwn(patterns, f)))
    )
      throw new Error('Use auto, integer, decimal or percent, once per column');
    if (
      tab.filter &&
      (!columns ||
        tab.rows[0].length !== columns ||
        tab.rows[0].some((v) => typeof v !== 'string' || !v.trim()))
    )
      throw new Error('Filtering needs a text header for every column');
  }
  return { tabs, formulas };
}

// Approximate Excel's digit-based width. A verbose note wraps without
// inflating every other column or forcing the entire printout into tiny type.
function measure(text: string) {
  return text.split(/\r\n?|\n/).map((line) => line.replace(/[^\x00-\xff]/gu, 'xx').length);
}

function populate(sheet: Worksheet, tab: SheetContent, design: OfficeDesign) {
  const palette = designSpecs[design];
  const color = (hex: string) => ({ argb: 'FF' + hex });
  sheet.views = [{ state: 'frozen', ySplit: 1, xSplit: tab.freezeFirstColumn ? 1 : 0 }];
  const widths: number[] = [];
  // Keep numeric headers, values and short exceptions (e.g. “missing”)
  // on the same edge. Centre short labels next to a numeric column.
  const metrics = new Set<number>();
  for (const row of tab.rows.slice(1))
    row.forEach((v, i) => {
      if (typeof v === 'number' || typeof v === 'object' || (tab.formats?.[i] ?? 'auto') !== 'auto')
        metrics.add(i);
    });
  const isSummary = tab.summaryRow && tab.rows.length > 1;
  let totalHeight = 0;
  for (const [i, row] of tab.rows.entries()) {
    const values: CellValue[] = row.map((value) =>
      typeof value === 'object' ? { formula: value.expression.slice(1) } : value,
    );
    const line = sheet.addRow(values);
    const summary = isSummary && i === tab.rows.length - 1;
    let lines = 1;
    line.eachCell((cell, col) => {
      const formula = typeof row[col - 1] === 'object';
      const text = formula ? '' : String(cell.value);
      const lengths = measure(text);
      const span = Math.max(...lengths);
      const format =
        i > 0 && (formula || typeof cell.value === 'number')
          ? (tab.formats?.[col - 1] ?? 'auto')
          : 'auto';
      if (format !== 'auto') cell.numFmt = patterns[format];
      const width = Math.max(
        11,
        formula ? 16 : 0,
        Math.min(46, span + (format === 'auto' ? 3 : 7) + (!i && tab.filter ? 3 : 0)),
      );
      widths[col - 1] = Math.max(widths[col - 1] ?? 0, width);
      const wrap = lengths.length > 1 || span > width - 3;
      if (wrap)
        lines = Math.max(
          lines,
          lengths.reduce((sum, n) => sum + Math.max(1, Math.ceil(n / (width - 5))), 0),
        );
      const numeric = metrics.has(col - 1);
      const horizontal = numeric
        ? 'right'
        : metrics.has(col - 2) && span <= 16
          ? 'center'
          : undefined;
      cell.alignment = { vertical: 'middle', horizontal, wrapText: wrap };
      cell.font = {
        name: officeFont(hasHan(text)),
        size: 11,
        bold: !i || summary,
        color: color(
          i && formula ? (design === 'journal' ? palette.series[1] : palette.accent) : palette.ink,
        ),
      };
      if (!i) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: color(palette.tint) };
        cell.border = { bottom: { style: 'thin', color: color(palette.accent) } };
      } else if (summary) {
        cell.border = { top: { style: 'thin', color: color(palette.rule) } };
      } else if (i % 2 === 0 && tab.rows.length >= 10) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: color(design === 'journal' ? 'FBF9F4' : 'F7F9FB'),
        };
      }
    });
    // Let Excel auto-size exceptionally long multiline notes.
    const height = (i ? 20 : 26) + (lines - 1) * 18;
    totalHeight += height;
    if (lines <= 17) line.height = height;
  }
  for (const [col, width] of widths.entries()) sheet.getColumn(col + 1).width = width;
  if (tab.filter)
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: tab.rows.length - (isSummary ? 1 : 0), column: widths.length },
    };
  // Fit compact tables to one page. A wide data export needs multiple
  // print columns rather than an illegibly small single page.
  const width = widths.reduce((s, w) => s + w, 0);
  const landscape = width > (totalHeight > 475 ? 119 : 90);
  sheet.headerFooter = { oddFooter: '&L&A&R&P / &N' };
  sheet.pageSetup = {
    ...sheet.pageSetup,
    paperSize: 9,
    orientation: landscape ? 'landscape' : 'portrait',
    margins: { left: 0.38, right: 0.38, top: 0.45, bottom: 0.5, header: 0.22, footer: 0.22 },
    fitToPage: true,
    fitToWidth: Math.max(1, Math.ceil(width / 191)),
    fitToHeight: totalHeight <= (landscape ? 670 : 840) ? 1 : 0,
    ...(tab.freezeFirstColumn ? { printTitlesColumn: 'A:A' } : {}),
    printTitlesRow: '1:1',
    horizontalCentered: true,
  };
}

export async function createSpreadsheet(input: Spreadsheet, design: OfficeDesign) {
  const { tabs, formulas } = inspectSheets(input);
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  book.creator = 'Waven';
  book.title = input.title;
  book.calcProperties.fullCalcOnLoad = !!formulas;
  for (const tab of tabs) populate(book.addWorksheet(tab.name), tab, design);
  const bytes = new Uint8Array(await book.xlsx.writeBuffer());
  if (!formulas) return bytes;
  const parts = await readOfficeArchive(bytes);
  await cacheNewFormulas(parts, formulas);
  return zipSync(Object.fromEntries(parts), { level: 6 });
}
