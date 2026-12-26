import { SaxesParser } from 'saxes';
import { cellName } from '../../contracts/src/workbook';

const sheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

export interface SheetCell {
  cell: string;
  type?: string;
  value?: string;
  formula?: string;
}

export type WorksheetIndex = Map<string, SheetCell[]>;

// ExcelJS and other readers disagree on multiple cached values. Validate
// before an engine chooses one. Collect values during this same pass for a
// read-only index, so a large sheet never needs a second XML tree to search.
export function validateWorksheet(bytes: Uint8Array, collect?: (cell: SheetCell) => void) {
  const xml = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Error('External entities and document types are not supported');
  const invalid = () => {
    throw new Error('Conflicting worksheet cell data');
  };
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0,
    cell = 0,
    fields = 0,
    field = 0,
    inline = 0;
  let row = 0,
    column = -1,
    explicitRow = false,
    rowDepth = 0;
  let record: SheetCell | undefined;
  const columns = new Set<string>();
  parser.on('opentag', (tag) => {
    depth++;
    if (tag.uri !== sheet) return;
    if (tag.local === 'row') {
      if (cell || rowDepth) invalid();
      rowDepth = depth;
      const r = tag.attributes.r?.value;
      explicitRow = !!r;
      const next = r ? Number(r) : row + 1;
      if (!Number.isInteger(next) || next <= row || next > 1048576) invalid();
      row = next;
      column = -1;
      columns.clear();
    }
    if (tag.local === 'c') {
      if (cell || !rowDepth || depth !== rowDepth + 1) invalid();
      let address = tag.attributes.r?.value;
      if (address) {
        const m = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(address);
        if (!m) return invalid();
        const n = Number(m[2]);
        if (!explicitRow && column < 0 && n >= row && n <= 1048576) row = n;
        if (n !== row) invalid();
        column = 0;
        for (let i = 0; i < m[1].length; i++) column = column * 26 + m[1].charCodeAt(i) - 64;
        column--;
      } else address = cellName(row - 1, ++column);
      if (column >= 16384) invalid();
      if (columns.has(address)) invalid();
      columns.add(address);
      cell = depth;
      fields = 0;
      if (collect) record = { cell: address, type: tag.attributes.t?.value };
    } else if (cell && depth === cell + 1) {
      field = tag.local === 'v' ? 1 : tag.local === 'f' ? 2 : tag.local === 'is' ? 4 : 0;
      if (field && (field & fields || (fields && (field === 4 || fields === 4)))) invalid();
      fields |= field;
      if (record) {
        if (field === 2) record.formula = '';
        else if (field) record.value = '';
      }
    } else if (record && field === 4 && tag.local === 't') inline = depth;
  });
  if (collect) {
    const text = (s: string) => {
      if (!record) return;
      if (field === 2) record.formula += s;
      else if (field === 1 || inline) record.value += s;
    };
    parser.on('text', text);
    parser.on('cdata', text);
  }
  parser.on('closetag', () => {
    if (rowDepth === depth) rowDepth = 0;
    if (inline === depth) inline = 0;
    if (cell && depth === cell + 1) field = 0;
    if (cell === depth) {
      if (record) collect?.(record);
      record = undefined;
      cell = 0;
    }
    depth--;
  });
  parser.on('error', () => {
    throw new Error('Invalid worksheet XML');
  });
  parser.write(xml).close();
}
