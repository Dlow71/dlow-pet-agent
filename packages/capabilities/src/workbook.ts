import { refreshedChart } from '../../contracts/src/chart-cache';
import type { SheetCell, WorksheetIndex } from './worksheet-check';
import { validateCell, coordinate, cellName } from '../../contracts/src/workbook';
import { zipSync } from 'fflate';
import { posix } from 'node:path';
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom';
import { parse, elements, serialized } from './office-xml';
import type { DocumentBlock } from './document-page';

const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function workbookSheets(parts: Map<string, Uint8Array>): { name: string; path: string }[] {
  const workbook = parse(parts.get('xl/workbook.xml')!);
  const relationships = parse(parts.get('xl/_rels/workbook.xml.rels') ?? new Uint8Array());
  const targets = new Map(
    Array.from(relationships.getElementsByTagName('Relationship')).map((element) => [
      element.getAttribute('Id'),
      element.getAttribute('Target') ?? '',
    ]),
  );
  return elements(workbook, SHEET, 'sheet').map((sheet) => {
    const target = targets.get(sheet.getAttributeNS(REL, 'id')) ?? '';
    const path = posix.normalize(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    if (!parts.has(path) || path.startsWith('../'))
      throw new Error('Unsupported worksheet relationship');
    return { name: sheet.getAttribute('name') ?? '', path };
  });
}

function cellText(cell: SheetCell, shared: string[]): string | number | boolean {
  const value = cell.value ?? '';
  if (cell.type === 's') return value ? (shared[Number(value)] ?? '') : '';
  if (cell.type === 'b') return value === '1';
  if (cell.type && cell.type !== 'n') return value;
  return value.trim() && Number.isFinite(Number(value)) ? Number(value) : value;
}

export interface CellEdit {
  sheet: string;
  cell: string;
  value?: string | number | boolean;
  expression?: string;
  formula?: { function: 'SUM' | 'AVERAGE' | 'MIN' | 'MAX'; range: string };
}

export function spreadsheetBlocks(parts: Map<string, Uint8Array>, index: WorksheetIndex) {
  const blocks: DocumentBlock[] = [];
  const shared = parts.has('xl/sharedStrings.xml')
    ? elements(parse(parts.get('xl/sharedStrings.xml')!), SHEET, 'si').map((node) =>
        elements(node, SHEET, 't')
          .map((text) => text.textContent)
          .join(''),
      )
    : [];
  for (const sheet of workbookSheets(parts)) {
    const records = index.get(sheet.path);
    if (!records) throw new Error('Unsupported worksheet relationship');
    for (const cell of records) {
      const missing =
        cell.formula !== undefined &&
        (cell.value === undefined || (cell.type !== 'str' && cell.value.trim() === ''));
      blocks.push({
        sheet: sheet.name,
        cell: cell.cell,
        value: missing ? null : cellText(cell, shared),
        ...(cell.formula !== undefined
          ? { formula: cell.formula, calculation: missing ? 'missing' : 'stored' }
          : {}),
      });
      if (blocks.length > 20000)
        throw new Error('Workbook contains more than 20000 populated cells');
    }
  }
  return blocks;
}

// Cache each row and cell once per write batch. Address edits keep styles,
// merged ranges and unrelated parts, even when extending the used range.
function sheetWriter(document: XmlDocument) {
  const data = elements(document, SHEET, 'sheetData')[0];
  if (!data) throw new Error('Worksheet data is missing');
  const rows = new Map<number, XmlElement>();
  const cells = new Map<string, XmlElement>();
  let top = Infinity,
    left = Infinity,
    bottom = -1,
    right = -1;
  const include = (address: string) => {
    const { row, col } = coordinate(address);
    top = Math.min(top, row);
    left = Math.min(left, col);
    bottom = Math.max(bottom, row);
    right = Math.max(right, col);
  };
  const dimension = elements(document, SHEET, 'dimension')[0];
  for (const point of dimension?.getAttribute('ref')?.split(':') ?? []) include(point);
  for (const row of elements(data, SHEET, 'row')) {
    const n = Number(row.getAttribute('r'));
    if (!n || rows.has(n)) throw new Error('Conflicting worksheet cell data');
    rows.set(n, row);
    for (const cell of elements(row, SHEET, 'c')) {
      const ref = cell.getAttribute('r');
      if (!ref || cells.has(ref) || coordinate(ref).row + 1 !== n)
        throw new Error('Conflicting worksheet cell data');
      cells.set(ref, cell);
      include(ref);
    }
  }
  const merged = elements(document, SHEET, 'mergeCell').map((node) => {
    const [start, end] = node.getAttribute('ref')!.split(':');
    return { start, first: coordinate(start), last: coordinate(end ?? start) };
  });
  return (address: string) => {
    const point = coordinate(address);
    if (
      merged.some(
        ({ start, first, last }) =>
          address !== start &&
          point.row >= first.row &&
          point.row <= last.row &&
          point.col >= first.col &&
          point.col <= last.col,
      )
    )
      throw new Error('Use the top-left cell of the merged range');
    const existing = cells.get(address);
    if (existing) {
      const formula = elements(existing, SHEET, 'f')[0];
      if (formula && !['', 'normal'].includes(formula.getAttribute('t') ?? ''))
        throw new Error('Change shared or array formulas in Excel or WPS');
      return existing;
    }
    const number = point.row + 1;
    let row = rows.get(number);
    if (!row) {
      row = document.createElementNS(SHEET, 'row');
      row.setAttribute('r', String(number));
      let before: XmlElement | null = null;
      for (const [n, node] of rows)
        if (n > number && (!before || n < Number(before.getAttribute('r')))) before = node;
      data.insertBefore(row, before);
      rows.set(number, row);
    }
    row.removeAttribute('spans');
    const cell = document.createElementNS(SHEET, 'c');
    cell.setAttribute('r', address);
    const next = elements(row, SHEET, 'c').find(
      (el) => coordinate(el.getAttribute('r')!).col > point.col,
    );
    row.insertBefore(cell, next ?? elements(row, SHEET, 'extLst')[0] ?? null);
    cells.set(address, cell);
    include(address);
    if (dimension)
      dimension.setAttribute('ref', cellName(top, left) + ':' + cellName(bottom, right));
    return cell;
  };
}

export function workbookWriteRestricted(parts: Map<string, Uint8Array>) {
  for (const [path, raw] of parts) {
    if (/^xl\/(?:externalLinks\/|connections\.xml|queryTables\/|macrosheets\/)/i.test(path))
      return true;
    if (
      /^xl\/(?:workbook|worksheets\/[^/]+)\.xml$/i.test(path) &&
      /<(?:[\w.-]+:)?(?:sheetProtection|workbookProtection)\b/i.test(
        Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8'),
      )
    )
      return true;
  }
  return false;
}

function expressionFor(edit: CellEdit) {
  if ([edit.formula, edit.expression, edit.value].filter((v) => v !== undefined).length !== 1)
    throw new Error('Provide exactly one cell value, formula or expression');
  if (edit.expression !== undefined) {
    validateCell(edit.expression, true);
    return edit.expression.slice(1);
  }
  if (!edit.formula) return;
  const { range } = edit.formula;
  if (
    !['SUM', 'AVERAGE', 'MIN', 'MAX'].includes(edit.formula.function) ||
    !/^\$?[A-Z]{1,3}\$?[1-9][0-9]{0,3}:\$?[A-Z]{1,3}\$?[1-9][0-9]{0,3}$/.test(range)
  )
    throw new Error('Only local SUM/AVERAGE/MIN/MAX ranges are supported');
  return edit.formula.function + '(' + range + ')';
}

export async function editWorkbook(parts: Map<string, Uint8Array>, edits: CellEdit[]) {
  let changes = 0;
  if (edits.length < 1 || edits.length > 1000) throw new Error('Provide 1–1000 cell edits');
  if (workbookWriteRestricted(parts))
    throw new Error('Workbook is read-only or uses external data');
  const sheets = workbookSheets(parts);
  const documents = new Map<string, XmlDocument>();
  const writers = new Map<string, ReturnType<typeof sheetWriter>>();
  const seen = new Set<string>();
  for (const edit of edits) {
    if (!/^[A-Z]{1,3}[1-9][0-9]{0,3}$/.test(edit.cell) || coordinate(edit.cell).col >= 256)
      throw new Error('Cells must be within rows 1–9999 and columns A–IV');
    const sheet = sheets.find((tab) => tab.name === edit.sheet);
    if (!sheet) throw new Error('Worksheet does not exist: ' + edit.sheet);
    const location = sheet.path + '!' + edit.cell;
    if (seen.has(location)) throw new Error('Provide one edit per cell');
    seen.add(location);
    const expression = expressionFor(edit);
    let document = documents.get(sheet.path);
    if (!document) {
      document = parse(parts.get(sheet.path)!);
      documents.set(sheet.path, document);
      writers.set(sheet.path, sheetWriter(document));
    }
    const cell = writers.get(sheet.path)!(edit.cell);
    for (const name of ['v', 'f', 'is'])
      for (const child of elements(cell, SHEET, name)) child.parentNode?.removeChild(child);
    cell.removeAttribute('t');
    if (expression !== undefined) {
      const formula = document.createElementNS(SHEET, 'f');
      formula.textContent = expression;
      cell.insertBefore(formula, elements(cell, SHEET, 'extLst')[0] ?? null);
    } else if (typeof edit.value === 'number') {
      if (!Number.isFinite(edit.value)) throw new Error('Cell numbers must be finite');
      const value = document.createElementNS(SHEET, 'v');
      value.textContent = String(edit.value);
      cell.insertBefore(value, elements(cell, SHEET, 'extLst')[0] ?? null);
    } else if (typeof edit.value === 'boolean') {
      cell.setAttribute('t', 'b');
      const value = document.createElementNS(SHEET, 'v');
      value.textContent = edit.value ? '1' : '0';
      cell.insertBefore(value, elements(cell, SHEET, 'extLst')[0] ?? null);
    } else if (typeof edit.value === 'string' && edit.value.length <= 10000) {
      cell.setAttribute('t', 'inlineStr');
      const inline = document.createElementNS(SHEET, 'is');
      const text = document.createElementNS(SHEET, 't');
      text.textContent = edit.value;
      text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      inline.appendChild(text);
      cell.insertBefore(inline, elements(cell, SHEET, 'extLst')[0] ?? null);
    } else throw new Error('Cell values must be text, a number or a boolean');
    changes++;
  }
  for (const [path, document] of documents) parts.set(path, serialized(document));
  const workbook = parse(parts.get('xl/workbook.xml')!);
  let calculation = elements(workbook, SHEET, 'calcPr')[0];
  if (!calculation) {
    calculation = workbook.createElementNS(SHEET, 'calcPr');
    workbook.documentElement!.appendChild(calculation);
  }
  calculation.setAttribute('fullCalcOnLoad', '1');
  calculation.setAttribute('forceFullCalc', '1');
  calculation.setAttribute('calcMode', 'auto');
  parts.set('xl/workbook.xml', serialized(workbook));
  if (parts.delete('xl/calcChain.xml')) {
    for (const path of ['xl/_rels/workbook.xml.rels', '[Content_Types].xml']) {
      const document = parse(parts.get(path)!);
      for (const element of Array.from(document.getElementsByTagName('*'))) {
        if (
          (element.getAttribute('Type') ?? '').endsWith('/calcChain') ||
          element.getAttribute('PartName') === '/xl/calcChain.xml'
        )
          element.parentNode?.removeChild(element);
      }
      parts.set(path, serialized(document));
    }
  }
  const chartPaths = [...parts.keys()].filter((path) => /^xl\/charts\/[^/]+\.xml$/i.test(path));
  const values = new Map<string, Result>();
  if (chartPaths.length)
    for (const input of edits) {
      if (input.value !== undefined) values.set(input.sheet + '!' + input.cell, input.value);
    }
  const recalculated = await refreshResults(
    parts,
    sheets,
    documents,
    chartPaths.length ? values : undefined,
  );
  const report = { updated: 0, needsReview: false };
  for (const path of chartPaths) {
    const original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      parts.get(path)!,
    );
    const next = refreshedChart(original, values, report);
    if (next !== original) parts.set(path, Buffer.from(next, 'utf8'));
  }
  return { changes, recalculated, chartUpdates: report.updated, chartReview: report.needsReview };
}

// The renderer and the separate Pi process use the same workbook engine.
// Keep the smaller WebAssembly core lazy. No browser, shell or provider calls.
type Result = number | string | boolean;
const cannotCompute = (address?: string) =>
  new Error(
    'Could not verify every formula locally' +
      (address ? ' (' + address.slice(0, 96) + ')' : '') +
      '. Read the stored formula and check the inputs, or recalculate in Excel or WPS.',
  );
export async function recalculateWorkbook(bytes: Uint8Array) {
  const { initWasm, openWorkbook } = await import('@betteroffice/xlsx');
  await initWasm(undefined, { png: false });
  const book = openWorkbook(bytes);
  try {
    const status = book.recalculate();
    if (status.budgetExhausted || status.limitedCells.length || status.unevaluatedCells?.length)
      throw cannotCompute(status.unevaluatedCells?.[0]?.address ?? status.limitedCells[0]);
    const result = book.exportStructured({
      maxCells: 50000,
      includeHiddenColumns: true,
      includeHiddenRows: true,
      includeHiddenSheets: true,
      includeDefinedNames: false,
    });
    if (!result.ok || result.content.truncated) throw cannotCompute();
    const results = new Map<string, Map<string, Result>>();
    for (const sheet of result.content.sheets) {
      for (const { anchor, value, formula, formulaResult } of sheet.cells) {
        if (anchor.kind !== 'cell' || !formula) continue;
        const name = anchor.sheet.name;
        if (
          formulaResult === 'limited' ||
          formulaResult === 'cycle' ||
          !(value.kind === 'text' || value.kind === 'number' || value.kind === 'bool') ||
          (value.kind === 'number' && !Number.isFinite(value.value))
        )
          throw cannotCompute(name + '!' + anchor.a1);
        let tab = results.get(name);
        if (!tab) results.set(name, (tab = new Map()));
        tab.set(anchor.a1, value.value);
      }
    }
    return {
      value(name: string, cell: string) {
        const found = results.get(name)?.get(cell);
        if (found === undefined) throw cannotCompute(name + '!' + cell);
        return found;
      },
    };
  } finally {
    book.dispose();
  }
}

/** Calculate once across all new tabs. A missing or unsupported result must
 * abort creation just as it does for an edit to an existing workbook. */
export async function cacheNewFormulas(parts: Map<string, Uint8Array>, expected: number) {
  const count = await refreshResults(parts, workbookSheets(parts), new Map());
  if (count !== expected) throw cannotCompute();
}

/** Keep the original package and styles. Import only the verified cached
 * values for formula cells. No chart, drawing or unknown part is regenerated. */
async function refreshResults(
  parts: Map<string, Uint8Array>,
  sheets: ReturnType<typeof workbookSheets>,
  documents: Map<string, XmlDocument>,
  values?: Map<string, Result>,
) {
  let count = 0;
  let results: Awaited<ReturnType<typeof recalculateWorkbook>> | undefined;
  for (const sheet of sheets) {
    const raw = parts.get(sheet.path)!;
    // Skip plain data sheets, including those with only formatting.
    if (
      !/<(?:[\w.-]+:)?f(?=[\s/>])/.test(
        Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8'),
      )
    )
      continue;
    const document = documents.get(sheet.path) ?? parse(raw);
    const formulas = elements(document, SHEET, 'f');
    if (!formulas.length) continue;
    // Take one snapshot before writing any caches, even across multiple tabs.
    results ??= await recalculateWorkbook(zipSync(Object.fromEntries(parts), { level: 1 }));
    let changed = false;
    for (const formula of formulas) {
      const cell = formula.parentNode as XmlElement;
      if (
        cell.localName !== 'c' ||
        !cell.getAttribute('r') ||
        ['array', 'dataTable'].includes(formula.getAttribute('t') ?? '')
      )
        throw cannotCompute();
      const result = results.value(sheet.name, cell.getAttribute('r')!);
      values?.set(sheet.name + '!' + cell.getAttribute('r'), result);
      const type = typeof result === 'boolean' ? 'b' : typeof result === 'string' ? 'str' : 'n';
      const text = typeof result === 'boolean' ? String(Number(result)) : String(result);
      const previous = elements(cell, SHEET, 'v')[0];
      count++;
      if ((cell.getAttribute('t') || 'n') === type && previous?.textContent === text) continue;
      if (type === 'n') cell.removeAttribute('t');
      else cell.setAttribute('t', type);
      const next = previous ?? document.createElementNS(SHEET, 'v');
      next.textContent = text;
      if (!previous) cell.insertBefore(next, formula.nextSibling);
      changed = true;
    }
    if (changed) parts.set(sheet.path, serialized(document));
  }
  return count;
}
