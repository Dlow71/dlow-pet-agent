import * as yauzl from 'yauzl';
import { zipSync } from 'fflate';
import { posix } from 'node:path';
import {
  DOMParser,
  XMLSerializer,
  type Document as XmlDocument,
  type Element as XmlElement,
} from '@xmldom/xmldom';

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PRESENTATION = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const MAX_FILE = 8 * 1024 * 1024,
  MAX_EXPANDED = 64 * 1024 * 1024,
  MAX_PART = 8 * 1024 * 1024;
type OfficeType = 'docx' | 'xlsx' | 'pptx';

function parse(bytes: Uint8Array): XmlDocument {
  const text = Buffer.from(bytes).toString('utf8');
  if (/<!DOCTYPE|<!ENTITY/i.test(text))
    throw new Error('External entities and document types are not supported');
  return new DOMParser({
    onError: (level, message) => {
      if (level !== 'warning') throw new Error(`Invalid Office XML: ${message}`);
    },
  }).parseFromString(text, 'application/xml');
}
function elements(root: XmlDocument | XmlElement, namespace: string, name: string): XmlElement[] {
  return Array.from(root.getElementsByTagNameNS(namespace, name));
}
function inlineTextNodes(paragraph: XmlElement, namespace: string): XmlElement[] {
  return elements(paragraph, namespace, 't').filter((node) => {
    let parent = node.parentNode;
    while (parent && parent !== paragraph) {
      if (
        parent.nodeType === 1 &&
        (parent as XmlElement).namespaceURI === namespace &&
        (parent as XmlElement).localName === 'p'
      )
        return false;
      parent = parent.parentNode;
    }
    return parent === paragraph;
  });
}
function serialized(document: XmlDocument): Uint8Array {
  return Buffer.from(new XMLSerializer().serializeToString(document));
}

export async function readOfficeArchive(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  if (bytes.length === 0 || bytes.length > MAX_FILE)
    throw new Error('Office files must be no larger than 8 MiB');
  const zip = await yauzl.fromBufferPromise(Buffer.from(bytes), {
    lazyEntries: true,
    validateEntrySizes: true,
    strictFileNames: true,
  });
  const parts = new Map<string, Uint8Array>();
  let total = 0,
    count = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      if (++count > 2000) throw new Error('Office archive contains too many entries');
      const name = entry.fileName;
      if (
        name.startsWith('/') ||
        name.includes('\\') ||
        name.split('/').includes('..') ||
        name.includes('\0') ||
        parts.has(name)
      )
        throw new Error('Unsafe or duplicate archive entry');
      if (entry.isEncrypted()) throw new Error('Encrypted Office files are not supported');
      if (entry.uncompressedSize > MAX_PART)
        throw new Error('An Office XML or media part is too large');
      if (name.endsWith('/')) continue;
      if (/vbaProject\.bin$/i.test(name)) throw new Error('Macro-enabled files are not supported');
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream) {
        const buffer = Buffer.from(chunk);
        size += buffer.length;
        total += buffer.length;
        if (size > MAX_PART || total > MAX_EXPANDED) {
          stream.destroy();
          throw new Error('Office archive expands beyond its size limit');
        }
        chunks.push(buffer);
      }
      parts.set(name, Buffer.concat(chunks));
    }
  } finally {
    zip.close();
  }
  const types = parts.get('[Content_Types].xml');
  if (!types || /macroEnabled/i.test(Buffer.from(types).toString('utf8')))
    throw new Error('Use a standard DOCX, XLSX or PPTX file without macros');
  return parts;
}

function typeOf(parts: Map<string, Uint8Array>): OfficeType {
  if (parts.has('word/document.xml')) return 'docx';
  if (parts.has('xl/workbook.xml')) return 'xlsx';
  if (parts.has('ppt/presentation.xml')) return 'pptx';
  throw new Error('The archive does not contain a supported Office document');
}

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

function cellText(cell: XmlElement, shared: string[]): string | number | boolean {
  const value = elements(cell, SHEET, 'v')[0]?.textContent ?? '';
  switch (cell.getAttribute('t')) {
    case 's':
      return shared[Number(value)] ?? '';
    case 'inlineStr':
      return elements(cell, SHEET, 't')
        .map((node) => node.textContent)
        .join('');
    case 'b':
      return value === '1';
    case 'str':
      return value;
    default:
      return value !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
  }
}

export async function readOffice(bytes: Uint8Array, cursor = 0): Promise<Record<string, unknown>> {
  if (!Number.isInteger(cursor) || cursor < 0) throw new Error('Invalid document cursor');
  const parts = await readOfficeArchive(bytes);
  const type = typeOf(parts);
  const blocks: Record<string, unknown>[] = [];
  if (type === 'docx' || type === 'pptx') {
    let paths = [...parts.keys()]
      .filter((path) =>
        type === 'docx'
          ? /^word\/(document|header\d+|footer\d+)\.xml$/.test(path)
          : /^ppt\/slides\/slide\d+\.xml$/.test(path),
      )
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (type === 'pptx') {
      const order = elements(parse(parts.get('ppt/presentation.xml')!), PRESENTATION, 'sldId');
      const relationships = parse(parts.get('ppt/_rels/presentation.xml.rels')!);
      const targets = new Map(
        Array.from(relationships.getElementsByTagName('Relationship')).map((element) => [
          element.getAttribute('Id'),
          element.getAttribute('Target') ?? '',
        ]),
      );
      paths = order.map((slide) => {
        const target = targets.get(slide.getAttributeNS(REL, 'id')) ?? '';
        const path = posix.normalize(target.startsWith('/') ? target.slice(1) : `ppt/${target}`);
        if (!parts.has(path)) throw new Error('Slide relationship is missing');
        return path;
      });
    }
    for (const path of paths) {
      const namespace = type === 'docx' ? WORD : DRAWING;
      const paragraphs = elements(parse(parts.get(path)!), namespace, 'p');
      for (const [index, paragraph] of paragraphs.entries()) {
        const text = inlineTextNodes(paragraph, namespace)
          .map((node) => node.textContent)
          .join('');
        if (text.trim())
          blocks.push({
            part: path,
            paragraph: index,
            text,
            ...(type === 'pptx' ? { slide: paths.indexOf(path) + 1 } : {}),
          });
        if (blocks.length > 10000) throw new Error('Document contains more than 10000 text blocks');
      }
    }
  } else {
    const shared = parts.has('xl/sharedStrings.xml')
      ? elements(parse(parts.get('xl/sharedStrings.xml')!), SHEET, 'si').map((node) =>
          elements(node, SHEET, 't')
            .map((text) => text.textContent)
            .join(''),
        )
      : [];
    for (const sheet of workbookSheets(parts)) {
      for (const cell of elements(parse(parts.get(sheet.path)!), SHEET, 'c')) {
        const formula = elements(cell, SHEET, 'f')[0]?.textContent;
        blocks.push({
          sheet: sheet.name,
          cell: cell.getAttribute('r'),
          value: cellText(cell, shared),
          ...(formula ? { formula } : {}),
        });
        if (blocks.length > 20000)
          throw new Error('Workbook contains more than 20000 populated cells');
      }
    }
  }
  const page: Record<string, unknown>[] = [];
  let characters = 0,
    index = cursor;
  for (; index < blocks.length; index++) {
    const block = blocks[index];
    const length = JSON.stringify(block).length;
    if (length > 12000) throw new Error('A document block is too large to send to the model');
    if (page.length >= 100 || characters + length > 12000) break;
    page.push(block);
    characters += length;
  }
  return {
    type,
    totalBlocks: blocks.length,
    blocks: page,
    nextCursor: index < blocks.length ? index : null,
  };
}

export interface TextReplacement {
  find: string;
  replace: string;
  all?: boolean;
  part?: string;
  paragraph?: number;
}
export interface CellEdit {
  sheet: string;
  cell: string;
  value?: string | number | boolean;
  formula?: { function: 'SUM' | 'AVERAGE' | 'MIN' | 'MAX'; range: string };
}

/** Preserve all untouched package parts; replacements retain the surrounding run formatting. */
export async function editOffice(
  bytes: Uint8Array,
  input: { replacements?: TextReplacement[]; cells?: CellEdit[] },
): Promise<{ bytes: Uint8Array; changes: number; type: OfficeType }> {
  const parts = await readOfficeArchive(bytes);
  const type = typeOf(parts);
  let changes = 0;
  if (type === 'docx' || type === 'pptx') {
    const replacements = input.replacements ?? [];
    if (replacements.length < 1 || replacements.length > 40)
      throw new Error('Provide 1–40 text replacements');
    const namespace = type === 'docx' ? WORD : DRAWING;
    const documents = [...parts.keys()]
      .filter((path) =>
        type === 'docx'
          ? /^word\/(document|header\d+|footer\d+)\.xml$/.test(path)
          : /^ppt\/slides\/slide\d+\.xml$/.test(path),
      )
      .map((path) => ({ path, document: parse(parts.get(path)!) }));
    for (const replacement of replacements) {
      if (!replacement.find || replacement.find.length > 2000 || replacement.replace.length > 10000)
        throw new Error('Invalid replacement text length');
      let found = 0;
      for (const { document, path } of documents) {
        if (replacement.part && replacement.part !== path) continue;
        for (const [paragraphIndex, paragraph] of elements(document, namespace, 'p').entries()) {
          if (replacement.paragraph !== undefined && replacement.paragraph !== paragraphIndex)
            continue;
          if (found && !replacement.all) break;
          const nodes = inlineTextNodes(paragraph, namespace);
          const text = nodes.map((node) => node.textContent ?? '').join('');
          const matches: number[] = [];
          let position = text.indexOf(replacement.find);
          while (position >= 0) {
            matches.push(position);
            if (!replacement.all) break;
            position = text.indexOf(replacement.find, position + replacement.find.length);
          }
          for (const start of matches.reverse()) {
            const end = start + replacement.find.length;
            let offset = 0,
              first = true;
            for (const node of nodes) {
              const content = node.textContent ?? '';
              const nodeEnd = offset + content.length;
              if (nodeEnd > start && offset < end) {
                const before = content.slice(0, Math.max(0, start - offset));
                const after = content.slice(Math.max(0, end - offset));
                node.textContent = before + (first ? replacement.replace : '') + after;
                node.setAttributeNS(
                  'http://www.w3.org/XML/1998/namespace',
                  'xml:space',
                  'preserve',
                );
                first = false;
              }
              offset = nodeEnd;
            }
            found++;
          }
        }
      }
      if (!found) throw new Error(`Text was not found: ${replacement.find.slice(0, 80)}`);
      changes += found;
    }
    for (const { path, document } of documents) parts.set(path, serialized(document));
  } else {
    const edits = input.cells ?? [];
    if (edits.length < 1 || edits.length > 1000) throw new Error('Provide 1–1000 cell edits');
    const sheets = workbookSheets(parts);
    const documents = new Map<string, XmlDocument>();
    for (const edit of edits) {
      if (!/^[A-Z]{1,3}[1-9][0-9]{0,3}$/.test(edit.cell))
        throw new Error('Cells must be within rows 1–9999 and columns A–IV');
      const column = edit.cell.match(/^[A-Z]+/)![0];
      let columnNumber = 0;
      for (const char of column) columnNumber = columnNumber * 26 + char.charCodeAt(0) - 64;
      if (columnNumber > 256) throw new Error('Cells must be within columns A–IV');
      const sheet = sheets.find((sheet) => sheet.name === edit.sheet);
      if (!sheet) throw new Error(`Worksheet does not exist: ${edit.sheet}`);
      if ((edit.value === undefined) === (edit.formula === undefined))
        throw new Error('Provide exactly one cell value or formula');
      const document = documents.get(sheet.path) ?? parse(parts.get(sheet.path)!);
      documents.set(sheet.path, document);
      const data = elements(document, SHEET, 'sheetData')[0];
      if (!data) throw new Error('Worksheet data is missing');
      const rowNumber = Number(edit.cell.match(/[0-9]+$/)![0]);
      let row = elements(data, SHEET, 'row').find(
        (row) => Number(row.getAttribute('r')) === rowNumber,
      );
      if (!row) {
        row = document.createElementNS(SHEET, 'row');
        row.setAttribute('r', String(rowNumber));
        data.insertBefore(
          row,
          elements(data, SHEET, 'row').find(
            (existing) => Number(existing.getAttribute('r')) > rowNumber,
          ) ?? null,
        );
      }
      let cell = elements(row, SHEET, 'c').find((cell) => cell.getAttribute('r') === edit.cell);
      if (!cell) {
        cell = document.createElementNS(SHEET, 'c');
        cell.setAttribute('r', edit.cell);
        const cells = elements(row, SHEET, 'c');
        row.insertBefore(
          cell,
          cells.find((existing) => {
            const ref = existing.getAttribute('r')?.match(/^[A-Z]+/)?.[0] ?? '';
            return ref.length > column.length || (ref.length === column.length && ref > column);
          }) ?? null,
        );
      }
      for (const name of ['v', 'f', 'is'])
        for (const child of elements(cell, SHEET, name)) child.parentNode?.removeChild(child);
      cell.removeAttribute('t');
      if (edit.formula) {
        if (
          !['SUM', 'AVERAGE', 'MIN', 'MAX'].includes(edit.formula.function) ||
          !/^\$?[A-Z]{1,3}\$?[1-9][0-9]{0,3}:\$?[A-Z]{1,3}\$?[1-9][0-9]{0,3}$/.test(
            edit.formula.range,
          )
        )
          throw new Error('Only local SUM/AVERAGE/MIN/MAX ranges are supported');
        const formula = document.createElementNS(SHEET, 'f');
        formula.textContent = `${edit.formula.function}(${edit.formula.range})`;
        cell.appendChild(formula);
      } else if (typeof edit.value === 'number') {
        if (!Number.isFinite(edit.value)) throw new Error('Cell numbers must be finite');
        const value = document.createElementNS(SHEET, 'v');
        value.textContent = String(edit.value);
        cell.appendChild(value);
      } else if (typeof edit.value === 'boolean') {
        cell.setAttribute('t', 'b');
        const value = document.createElementNS(SHEET, 'v');
        value.textContent = edit.value ? '1' : '0';
        cell.appendChild(value);
      } else if (typeof edit.value === 'string' && edit.value.length <= 10000) {
        cell.setAttribute('t', 'inlineStr');
        const inline = document.createElementNS(SHEET, 'is');
        const text = document.createElementNS(SHEET, 't');
        text.textContent = edit.value;
        text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
        inline.appendChild(text);
        cell.appendChild(inline);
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
  }
  const output = zipSync(Object.fromEntries(parts), { level: 6 });
  if (output.length > MAX_FILE) throw new Error('The output exceeds the 8 MiB file limit');
  return { bytes: output, changes, type };
}

export async function createOffice(input: {
  format: OfficeType;
  title: string;
  paragraphs?: string[];
  rows?: (string | number | boolean)[][];
  sheetName?: string;
  slides?: { title: string; bullets: string[] }[];
}): Promise<Uint8Array> {
  if (!input.title || input.title.length > 300)
    throw new Error('Provide a title of 1–300 characters');
  if (input.format === 'docx') {
    const paragraphs = input.paragraphs ?? [];
    if (paragraphs.length > 200 || paragraphs.some((text) => text.length > 10000))
      throw new Error('Use at most 200 paragraphs, 10000 characters each');
    const { Document, Paragraph, Packer, HeadingLevel } = await import('docx');
    return Packer.toBuffer(
      new Document({
        sections: [
          {
            children: [
              new Paragraph({ text: input.title, heading: HeadingLevel.TITLE }),
              ...paragraphs.map((text) => new Paragraph({ text, spacing: { after: 160 } })),
            ],
          },
        ],
      }),
    );
  }
  if (input.format === 'xlsx') {
    const rows = input.rows ?? [];
    if (
      rows.length > 1000 ||
      rows.some((row) => row.length > 100) ||
      rows.reduce((n, row) => n + row.length, 0) > 10000
    )
      throw new Error('Use at most 10000 cells, 1000 rows and 100 columns');
    if (
      rows.some((row) =>
        row.some((value) =>
          typeof value === 'string'
            ? value.length > 10000
            : typeof value === 'number'
              ? !Number.isFinite(value)
              : typeof value !== 'boolean',
        ),
      )
    )
      throw new Error('Unsupported cell value');
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Dlow Pet';
    const sheet = workbook.addWorksheet(input.sheetName || 'Sheet1');
    sheet.addRows(rows);
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.getRow(1).font = { bold: true, color: { argb: 'FF33422C' } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEDD' } };
    sheet.columns.forEach((column) => {
      column.width = 22;
    });
    return new Uint8Array(await workbook.xlsx.writeBuffer());
  }
  if (input.format === 'pptx') {
    const slides = input.slides ?? [];
    if (
      slides.length < 1 ||
      slides.length > 20 ||
      slides.some(
        (slide) =>
          slide.title.length > 300 ||
          slide.bullets.length > 10 ||
          slide.bullets.some((text) => text.length > 2000),
      )
    )
      throw new Error('Use 1–20 slides with at most 10 short bullet points per slide');
    const { default: PptxGenJS } = await import('pptxgenjs');
    const presentation = new PptxGenJS();
    presentation.layout = 'LAYOUT_WIDE';
    presentation.author = 'Dlow Pet';
    presentation.title = input.title;
    for (const item of slides) {
      const slide = presentation.addSlide();
      slide.background = { color: 'FAFCF6' };
      slide.addText(item.title, {
        x: 0.7,
        y: 0.55,
        w: 11.9,
        h: 1.0,
        fontFace: 'Aptos',
        fontSize: 30,
        bold: true,
        color: '33422C',
        breakLine: false,
      });
      slide.addText(
        item.bullets.map((text) => ({
          text,
          options: { bullet: { indent: 18 }, breakLine: true },
        })),
        {
          x: 0.85,
          y: 1.95,
          w: 11.4,
          h: 4.5,
          fontFace: 'Aptos',
          fontSize: 21,
          color: '526349',
          paraSpaceAfter: 20,
          margin: 0.1,
          fit: 'shrink',
        },
      );
    }
    return new Uint8Array((await presentation.write({ outputType: 'arraybuffer' })) as ArrayBuffer);
  }
  throw new Error('Supported formats are docx, xlsx and pptx');
}
