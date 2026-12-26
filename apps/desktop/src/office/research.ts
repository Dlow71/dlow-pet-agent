import type { Piece } from './document';

export type Finding = { piece: Piece; message: string; detail?: string };
export const heading = (p: Piece) =>
  p.at.kind === 'docx' &&
  (p.at.level != null ||
    /^(?:第[一二三四五六七八九十百\d]+[章节]|(?:\d+\.){1,3}\d+[\s、]|摘\s*要$|Abstract$|参考文献$|References$|致谢$|结论$)/i.test(
      p.text.trim(),
    ));

export function section(pieces: Piece[], start: Piece) {
  const i = pieces.indexOf(start);
  const range: Piece[] = [];
  for (const p of pieces.slice(i + 1)) {
    if (heading(p) || /^(?:关\s*键\s*词|key\s*words)(?:\s|[:：]|$)/i.test(p.text.trim())) break;
    if (p.text.trim()) range.push(p);
  }
  return range;
}

// This is a literal cross-check of numbered references, not a claim about academic quality.
export function inspectThesis(pieces: Piece[]) {
  const findings: Finding[] = [];
  const bibliography = new Map<number, Piece>(),
    citations = new Map<number, Piece>();
  const occurrences = new Map<number, Piece[]>();
  const repeated = new Map<string, string>();
  let references = false,
    numbered = false,
    previousLevel: number | undefined;
  for (const p of pieces) {
    const s = p.text.trim();
    if (!s) continue;
    if (/^(?:参\s*考\s*文\s*献|references|bibliography)\s*[:：]?$/i.test(s)) {
      references = true;
      continue;
    }
    if (references && /^(?:附录|致谢|appendix|acknowledg)/i.test(s)) break;
    if (references) {
      const entry = /^(?:[\[［](\d+)[\]］]|(\d+)[.、]\s)/.exec(s);
      if (entry) {
        numbered = true;
        const n = Number(entry[1] || entry[2]);
        if (bibliography.has(n))
          findings.push({ piece: p, message: 'Duplicate reference number', detail: '[' + n + ']' });
        bibliography.set(n, p);
      }
      continue;
    }
    if (p.at.kind === 'docx' && p.at.level !== undefined) {
      if (previousLevel !== undefined && p.at.level > previousLevel + 1)
        findings.push({ piece: p, message: 'Skipped heading level' });
      previousLevel = p.at.level;
    }
    if (
      /(?:待补充|待完善|待核实|此处插入|TODO\b|TBD\b|未找到引用源|reference source not found|bookmark not defined)/i.test(
        s,
      )
    )
      findings.push({ piece: p, message: 'Unresolved placeholder' });
    const normalized = s.replace(/\s/g, '');
    if (normalized.length >= 36 && repeated.has(normalized))
      findings.push({ piece: p, message: 'Repeated paragraph', detail: repeated.get(normalized) });
    else repeated.set(normalized, p.label);
    for (const hit of s.matchAll(/[\[［](\d{1,4}(?:\s*[,，、\-–—]\s*\d{1,4})*)[\]］]/g)) {
      for (const item of hit[1].split(/[,，、]/)) {
        const [from, to] = item.split(/[\-–—]/).map(Number);
        if (to && (to < from || to - from > 100)) continue;
        for (let n = from; n <= (to || from); n++) {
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
      if (!citations.has(n))
        findings.push({ piece, message: 'No matching citation', detail: '[' + n + ']' });
  }
  const links = [...new Set([...citations.keys(), ...bibliography.keys()])]
    .sort((a, b) => a - b)
    .map((number) => ({
      number,
      entry: bibliography.get(number),
      uses: occurrences.get(number) ?? [],
    }));
  return { findings, citations, bibliography, links };
}

export function matchQuery(query: string) {
  const words = query.trim().toLowerCase().split(/\s+/);
  if (!words[0]) return (_: Piece) => true;
  return (piece: Piece) => {
    const text = (piece.label + ' ' + piece.text + ' ' + (piece.display ?? '')).toLowerCase();
    return words.every((word) => text.includes(word));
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
