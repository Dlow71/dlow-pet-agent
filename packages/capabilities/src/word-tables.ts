import type { Element } from '@xmldom/xmldom';
import { numberedCaption } from '../../contracts/src/numbered-objects';
import { parseWordXml } from './word-feedback';
import { readWordParts } from './word-parts';

export type WordTable = { paragraph: number; caption: string; rows: string[][] };
export type WordTables = { items: WordTable[]; skipped: boolean };
const documentPath = 'word/document.xml';
const stylesPath = 'word/styles.xml';
const bad = () => new Error('Cannot read the document tables');
const decoder = new TextDecoder('utf-8', { fatal: true });
const children = (el: Element) =>
  Array.from(el.childNodes).filter((e) => e.nodeType === 1) as Element[];
const all = (el: Element, name: string) =>
  Array.from(el.getElementsByTagNameNS(el.namespaceURI, name));
const attr = (e: Element, name: string) => e.getAttributeNS(e.namespaceURI, name) ?? '';
const unsafe = new Set([
  'vanish',
  'webHidden',
  'specVanish',
  'del',
  'ins',
  'moveFrom',
  'moveTo',
  'vertAlign',
  'numPr',
  'caps',
  'smallCaps',
  'vMerge',
  'hMerge',
  'gridBefore',
  'gridAfter',
  'tblPrChange',
  'tblGridChange',
  'tcPrChange',
  'trPrChange',
  'cellIns',
  'cellDel',
  'cellMerge',
  'rPrChange',
  'pPrChange',
  'bidiVisual',
  'textDirection',
]);

// Formatting can change the meaning of a value (e.g. a superscript or
// hidden digit). Skip those styles, including styles which inherit them.
function excludedStyles(xml: Uint8Array | undefined) {
  const blocked = new Set<string>();
  if (!xml) return blocked;
  const root = parseWordXml(decoder.decode(xml)).documentElement!;
  const derived = new Map<string, string[]>();
  const defaults = new Set<string>();
  for (const style of children(root)) {
    if (style.localName !== 'style' && style.localName !== 'docDefaults') continue;
    const id = attr(style, 'styleId');
    if (/^(1|true|on)$/i.test(attr(style, 'default'))) defaults.add(id);
    if (all(style, '*').some((el) => unsafe.has(el.localName ?? ''))) blocked.add(id);
    const parent = all(style, 'basedOn')[0];
    if (parent) {
      const key = attr(parent, 'val');
      if (!derived.has(key)) derived.set(key, []);
      derived.get(key)!.push(id);
    }
  }
  for (const id of blocked) {
    if (defaults.has(id)) blocked.add('');
    for (const child of derived.get(id) ?? []) blocked.add(child);
  }
  return blocked;
}
function ordinary(el: Element, blocked: Set<string>) {
  if (blocked.has('')) return false;
  for (const child of Array.from(el.getElementsByTagNameNS('*', '*'))) {
    const name = child.localName;
    if (
      child.namespaceURI !== el.namespaceURI ||
      !name ||
      unsafe.has(name) ||
      (name === 'gridSpan' && attr(child, 'val') !== '1') ||
      ((name === 'rStyle' || name === 'pStyle' || name === 'tblStyle') &&
        blocked.has(attr(child, 'val')))
    )
      return false;
  }
  return true;
}

function text(p: Element) {
  let value = '';
  for (const run of children(p)) {
    if (
      [
        'pPr',
        'bookmarkStart',
        'bookmarkEnd',
        'proofErr',
        'commentRangeStart',
        'commentRangeEnd',
      ].includes(run.localName ?? '')
    )
      continue;
    if (run.localName !== 'r') return;
    for (const token of children(run)) {
      if (token.localName === 'rPr' || token.localName === 'commentReference') continue;
      if (token.localName !== 't' || children(token).length) return;
      value += token.textContent ?? '';
      if (value.length > 512) return;
    }
  }
  if (!/[\p{Cc}\u2028\u2029]/u.test(value)) return value;
}

// Only direct, simple body tables. Do not flatten revisions, merged cells,
// nested rows, field results, graphics or equations into plausible-looking
// numbers. The original Word document is never modified.
function matrix(table: Element) {
  const rows: string[][] = [];
  for (const row of children(table)) {
    if (row.localName === 'tblPr' || row.localName === 'tblGrid') continue;
    if (row.localName !== 'tr' || rows.length >= 101) return;
    const cells: string[] = [];
    for (const cell of children(row)) {
      if (cell.localName === 'trPr' || cell.localName === 'tblPrEx') continue;
      if (cell.localName !== 'tc' || cells.length >= 24) return;
      const parts = children(cell).filter((part) => part.localName !== 'tcPr');
      if (parts.length !== 1 || parts[0].localName !== 'p') return;
      const content = text(parts[0]);
      if (content === undefined || (!rows.length && !content.trim())) return;
      cells.push(content);
    }
    if (cells.length < 2 || (rows.length && cells.length !== rows[0].length)) return;
    rows.push(cells);
  }
  return rows.length > 1 ? rows : undefined;
}

export function wordTables(bytes: Uint8Array): WordTables {
  const parts = readWordParts(bytes, new Set([documentPath, stylesPath]), true);
  if (!parts[documentPath]) throw bad();
  const doc = parseWordXml(decoder.decode(parts[documentPath])).documentElement!;
  const ns = doc.namespaceURI;
  if (
    doc.localName !== 'document' ||
    (ns !== 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' &&
      ns !== 'http://purl.oclc.org/ooxml/wordprocessingml/main')
  )
    throw bad();
  const body = children(doc).find((c) => c.namespaceURI === ns && c.localName === 'body');
  if (!body) throw bad();
  const total = all(body, 'tbl').length;
  if (!total) return { items: [], skipped: false };
  const blocked = excludedStyles(parts[stylesPath]);
  const paragraphs = all(doc, 'p');
  if (paragraphs.length > 50000) throw bad();
  const labels = new Map(paragraphs.map((p, i) => [p, i + 1]));
  const items: WordTable[] = [];
  let cells = 0,
    chars = 0;
  const content = children(body);
  for (const [i, t] of content.entries()) {
    if (items.length >= 64) break;
    if (t.namespaceURI !== ns || t.localName !== 'tbl' || !ordinary(t, blocked)) continue;
    const rows = matrix(t);
    if (!rows) continue;
    const paragraph = labels.get(all(t, 'p')[0]);
    if (!paragraph) continue;
    cells += rows.length * rows[0].length;
    chars += rows.reduce((n, row) => n + row.join('').length, 0);
    if (cells > 10000 || chars > 500000) break;
    const p = content[i - 1];
    const label =
      p?.namespaceURI === ns && p.localName === 'p' && ordinary(p, blocked) ? text(p)?.trim() : '';
    const caption =
      label &&
      (numberedCaption(label, 'table') ||
        (label.length <= 200 && /^(?:表|Table)\s*[A-Z](?=\s|$|[:：])/i.test(label)))
        ? label
        : '';
    items.push({ paragraph, caption, rows });
  }
  return { items, skipped: items.length < total };
}
