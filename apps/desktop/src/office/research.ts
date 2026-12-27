import { possibleFieldError } from '../../../../packages/contracts/src/office';
import { wordParagraph, type Piece } from './document';

export type Finding = { piece: Piece; message: string; detail?: string };
export function citationNumbers(value: string) {
  // Fold only numerals and punctuation. General normalization would also
  // convert superscripts or other symbols in a formula into citation numbers.
  return value
    .replace(/[０-９]/g, (x) => String(x.charCodeAt(0) - 0xff10))
    .replace(/[［【〔]/g, '[')
    .replace(/[］】〕]/g, ']')
    .replace(/[，、;；]/g, ',')
    .replace(/[–—－]/g, '-');
}
function referencesHeading(value: string) {
  if (value.length > 96) return false;
  const title = value
    .replace(/\s+/g, '')
    .replace(/^(?:第[一二三四五六七八九十百\d]+章|\d+(?:\.\d+)*[.、]?)/, '')
    .replace(/[:：]$/, '');
  return /^(?:参考文献(?:references)?|參考文獻|参考资料|参考书目|材料索引|资料来源|文献目录|references|bibliography|workscited)$/i.test(
    title,
  );
}
export const tableCell = (p: Piece) =>
  p.at.kind === 'docx' && /(?:^|:)t\d+:r\d+c\d+(?=:|$)/.test(p.at.story);
export const heading = (p: Piece) =>
  p.at.kind === 'docx' &&
  !p.contents &&
  !tableCell(p) &&
  (p.at.level != null ||
    referencesHeading(p.text) ||
    (p.text.length <= 110 &&
      /^(?:第[一二三四五六七八九十百\d]+[章节]|(?:\d+\.){1,3}\d+\s+(?=[\p{L}《“「(（])|摘\s*要$|Abstract$|参考文献$|References$|致谢$|结论$)/iu.test(
        p.text.trim(),
      )));

export function section(pieces: Piece[], start: Piece, index = pieces.indexOf(start)) {
  const range: Piece[] = [];
  const parent = start.at.kind === 'docx' ? start.at.level : undefined;
  if (index < 0 || pieces[index] !== start) return range;
  for (let i = index + 1; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.contents || /^(?:关\s*键\s*词|key\s*words)(?:\s|[:：]|$)/i.test(p.text.trim())) break;
    if (heading(p)) {
      if (parent != null && p.at.kind === 'docx' && p.at.level != null && p.at.level > parent)
        continue;
      break;
    }
    if (!tableCell(p) && p.text.replaceAll('\ufffc', '').trim()) range.push(p);
  }
  return range;
}

// This is a literal cross-check of numbered references, not a claim about academic quality.
export function inspectThesis(pieces: Piece[]) {
  const findings: Finding[] = [];
  const bibliography = new Map<number, Piece>(),
    citations = new Map<number, Piece>();
  const occurrences = new Map<number, Piece[]>();
  const duplicates = new Map<number, Piece[]>();
  let remaining = 100000;
  let partial = false;
  const repeated = new Map<string, string>();
  let references = false,
    numbered = false,
    previousLevel: number | undefined;
  for (const p of pieces) {
    const s = p.text.trim();
    if (!s) continue;
    if (p.contents) {
      const dest = p.contents.target && wordParagraph(pieces, p.contents.target);
      const title = (v: string) => v.replace(/[\s\ufffc]/gu, '');
      const cached = title(s.split('\t')[0]);
      if (
        possibleFieldError(s) ||
        (dest && cached && title(dest.text) && !cached.endsWith(title(dest.text)))
      ) {
        findings.push({ piece: p, message: 'Check this contents entry against its heading' });
      }
      continue;
    }
    if (referencesHeading(s)) {
      references = true;
      continue;
    }
    if (references && /^(?:附\s*录|致\s*谢|appendix|acknowledg|后记)/i.test(s)) references = false;
    if (references) {
      const entry = /^(?:\[\s*(\d{1,4})\s*\]|(\d{1,4})[.．,]\s)/.exec(citationNumbers(s));
      if (entry) {
        numbered = true;
        const n = Number(entry[1] || entry[2]);
        const old = bibliography.get(n);
        if (old) {
          const options = duplicates.get(n) ?? [old];
          options.push(p);
          duplicates.set(n, options);
          findings.push({ piece: p, message: 'Duplicate reference number', detail: '[' + n + ']' });
        } else bibliography.set(n, p);
      }
      continue;
    }
    if (p.at.kind === 'docx' && p.at.level !== undefined) {
      if (previousLevel !== undefined && p.at.level > previousLevel + 1)
        findings.push({ piece: p, message: 'Skipped heading level' });
      previousLevel = p.at.level;
    }
    if (possibleFieldError(s) || /(?:待补充|待完善|待核实|此处插入|TODO\b|TBD\b)/i.test(s))
      findings.push({ piece: p, message: 'Unresolved placeholder' });
    const normalized = s.replace(/\s/g, '');
    if (normalized.length >= 36 && repeated.has(normalized))
      findings.push({ piece: p, message: 'Repeated paragraph', detail: repeated.get(normalized) });
    else repeated.set(normalized, p.label);
    if (partial || !/[\[［【〔]/.test(s)) continue;
    scan: for (const hit of citationNumbers(s).matchAll(
      /\[\s*(\d{1,4}(?:\s*[,-]\s*\d{1,4})*)\s*\]/g,
    )) {
      for (const item of hit[1].split(',')) {
        if (!/^\s*\d+\s*(?:-\s*\d+\s*)?$/.test(item)) continue;
        const [from, to] = item.split('-').map(Number);
        if (to !== undefined && (to < from || to - from > 100)) {
          findings.push({ piece: p, message: 'Check citation range', detail: hit[0].slice(0, 60) });
          continue;
        }
        for (let n = from; n <= (to ?? from); n++) {
          if (--remaining < 0) {
            partial = true;
            break scan;
          }
          if (!citations.has(n)) citations.set(n, p);
          const uses = occurrences.get(n) ?? [];
          if (uses.at(-1) !== p) uses.push(p);
          occurrences.set(n, uses);
        }
      }
    }
  }
  if (numbered) {
    for (const [n, piece] of citations)
      if (!bibliography.has(n))
        findings.push({ piece, message: 'Reference number missing', detail: '[' + n + ']' });
    for (const [n, piece] of bibliography)
      if (!partial && !citations.has(n))
        findings.push({ piece, message: 'No matching citation', detail: '[' + n + ']' });
  }
  const links = [...new Set([...citations.keys(), ...bibliography.keys()])]
    .sort((a, b) => a - b)
    .map((number) => ({
      number,
      entry: duplicates.has(number) ? undefined : bibliography.get(number),
      ...(duplicates.has(number) ? { candidates: duplicates.get(number) } : {}),
      uses: occurrences.get(number) ?? [],
    }));
  return { findings, citations, bibliography, links, partial };
}

const searchLine = (piece: Piece) =>
  (piece.label + ' ' + piece.text + ' ' + (piece.display ?? '')).toLowerCase();
const queryTerms = (query: string) => query.trim().toLowerCase().split(/\s+/);
const matchesAll = (line: string, words: string[]) => words.every((term) => line.includes(term));

export function matchQuery(query: string) {
  const terms = queryTerms(query);
  if (!terms[0]) return (_: Piece) => true;
  return (piece: Piece) => matchesAll(searchLine(piece), terms);
}

// Bound the folded text cache to this immutable list in the current tab.
// It is never shared across documents, revisions, or navigation filters.
export function navigationSearch<T extends Finding>(rows: T[]) {
  const keys: string[] = [];
  let budget = 2_000_000;
  return (query: string) => {
    const words = queryTerms(query);
    if (!words[0]) return rows;
    return rows.filter(({ piece }, i) => {
      let text = keys[i];
      if (text === undefined) {
        text = searchLine(piece);
        if (text.length <= budget) {
          keys[i] = text;
          budget -= text.length;
        }
      }
      return matchesAll(text, words);
    });
  };
}

// Only explicit links in the local notebook become topics, never filename paths or commands.
export function notebookTopics(note: string) {
  const terms = new Map<string, string>();
  for (const hit of note.matchAll(/\[\[([^\[\]\r\n]{1,64})\]\]/g)) {
    const label = hit[1].trim().replace(/\s+/g, ' ');
    const key = label.toLowerCase();
    if (label && !terms.has(key)) terms.set(key, label);
  }
  return [...terms.values()];
}
