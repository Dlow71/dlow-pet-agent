import { DOMParser, XMLSerializer, type Document, type Element } from '@xmldom/xmldom';
import type { FeedbackEntry, FeedbackKind, WordAnchor } from '../../contracts/src/feedback';
import { contentsReader, type ContentsEntry } from './word-contents';
import { FeedbackIndex } from './feedback';

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const strict = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
const w14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const w15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const decoder = new TextDecoder('utf-8', { fatal: true });
const isWord = (e: Element) => e.namespaceURI === word || e.namespaceURI === strict;
const attr = (e: Element, name: string) => e.getAttributeNS(e.namespaceURI, name) ?? '';
const yes = (v: string) => /^(1|true|on)$/i.test(v);
const invalid = () => new Error('Invalid Word feedback data');
export function parseWordXml(xml: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Error('External entities and document types are not supported');
  if (xml.includes('\x00')) throw invalid();
  return new DOMParser({
    onError(level) {
      if (level !== 'warning') throw invalid();
    },
  }).parseFromString(xml, 'application/xml');
}
function descendants(node: Document | Element, name: string) {
  return Array.from(node.getElementsByTagNameNS('*', name)).filter(isWord);
}
function children(e: Element, visit: (child: Element) => void) {
  for (let child = e.firstChild; child; child = child.nextSibling)
    if (child.nodeType === 1) visit(child as Element);
}
function textToken(node: Element, deleted = false) {
  switch (node.localName) {
    case 'delText':
      return deleted ? (node.textContent ?? '') : '';
    case 't':
      return node.textContent ?? '';
    case 'tab':
      // A tab stop in paragraph properties is layout, not a character.
      return (node.parentNode as Element)?.localName === 'tabs' ? '' : '\t';
    case 'br':
    case 'cr':
      return '\n';
    case 'noBreakHyphen':
      return '\u2011';
    case 'softHyphen':
      return '\u00ad';
    default:
      return '';
  }
}
function inline(root: Element, deleted = false) {
  let text = '';
  function walk(e: Element, depth: number) {
    if (depth > 96) throw invalid();
    if (isWord(e)) {
      if (
        e !== root &&
        (e.localName === 'p' || (!deleted && (e.localName === 'del' || e.localName === 'moveFrom')))
      )
        return;
      text += textToken(e, deleted);
    }
    children(e, (c) => walk(c, depth + 1));
  }
  walk(root, 0);
  return text;
}

export interface WordLine {
  text: string;
  /** Positions in the accepted story including preceding comment reference atoms. */
  refs: number[];
  revised: boolean;
  contents?: ContentsEntry;
}

const revisions = new Map<string, FeedbackKind>([
  ['ins', 'insertion'],
  ['del', 'deletion'],
  ['moveFrom', 'moveFrom'],
  ['moveTo', 'moveTo'],
  ['pPrChange', 'format'],
  ['rPrChange', 'format'],
  ['sectPrChange', 'format'],
]);

type Point = { part: string; paragraph: number; offset: number };
type Marker = {
  start?: Point;
  end?: Point;
  point?: Point;
  ambiguous?: boolean;
  // Source w:t offsets for the literal editor. The displayed offsets also
  // count tabs, line breaks and hyphens represented by separate elements.
  textStart?: number;
  textEnd?: number;
};
const range = (start: Point, end = start): WordAnchor => ({
  ...start,
  endParagraph: end.paragraph,
  endOffset: end.offset,
});
const idOf = (e: Element) => {
  const id = attr(e, 'id');
  if (!/^[\w-]{1,80}$/.test(id)) throw invalid();
  return id;
};
const metadata = (e: Element) => ({ author: attr(e, 'author'), date: attr(e, 'date') });

type OnStory = (part: string, paragraphs: Element[], lines: WordLine[]) => void;

function readStory(
  xml: string,
  part: string,
  markers: Map<string, Marker>,
  index: FeedbackIndex,
  onStory?: OnStory,
) {
  const paragraphs = descendants(parseWordXml(xml), 'p');
  if (paragraphs.length > 50000) throw invalid();
  const lines: WordLine[] = [];
  const contents = /<(?:[\w.-]+:)?(?:instrText|fldSimple)\b/.test(xml)
    ? contentsReader()
    : undefined;
  for (const [i, p] of paragraphs.entries()) {
    const line: WordLine = { text: '', refs: [], revised: false };
    lines.push(line);
    let textOffset = 0;
    const here = (): Point => ({ part, paragraph: i + 1, offset: line.text.length });
    let highlight: { color: string; start: Point; end: Point } | undefined;
    const flush = () => {
      if (!highlight) return;
      const { start, end } = highlight;
      const quote = line.text.slice(start.offset, end.offset);
      if (quote.trim())
        index.add({
          id: 'h-' + part + '-' + i + '-' + start.offset,
          kind: 'highlight',
          quote,
          word: range(start, end),
        });
      highlight = undefined;
    };
    function walk(e: Element, depth: number) {
      if (depth > 96) throw invalid();
      if (!isWord(e)) {
        children(e, (c) => walk(c, depth + 1));
        return;
      }
      const tag = e.localName!;
      if (e !== p && tag === 'p') return;
      contents?.visit(e, i);
      const kind = revisions.get(tag);
      if (kind) {
        line.revised = true;
        const start = here();
        const deleted = kind === 'deletion' || kind === 'moveFrom';
        if (!deleted && kind !== 'format') children(e, (c) => walk(c, depth + 1));
        const quote = deleted ? inline(e, true) : line.text.slice(start.offset);
        if (quote || kind === 'format')
          index.add({
            id: 'r-' + part + '-' + tag + '-' + idOf(e),
            kind,
            ...metadata(e),
            word: range(start, here()),
            quote,
            visual: kind === 'format' || undefined,
          });
        return;
      }
      if (tag === 'commentRangeStart' || tag === 'commentRangeEnd' || tag === 'commentReference') {
        if (markers.size >= 10000) throw invalid();
        const id = idOf(e);
        const marker = markers.get(id) ?? {};
        const key =
          tag === 'commentRangeStart' ? 'start' : tag === 'commentRangeEnd' ? 'end' : 'point';
        if (marker[key]) marker.ambiguous = true;
        marker[key] = here();
        if (key === 'start') marker.textStart = textOffset;
        if (key === 'end') marker.textEnd = textOffset;
        if (key === 'point') line.refs.push(line.text.length + line.refs.length);
        markers.set(id, marker);
        return;
      }
      let color = '';
      if (tag === 'r') {
        children(e, (pr) => {
          if (isWord(pr) && pr.localName === 'rPr')
            children(pr, (x) => {
              if (isWord(x) && x.localName === 'highlight') color = attr(x, 'val');
            });
        });
        if (highlight && highlight.color !== color) flush();
      }
      const start = here();
      const token = textToken(e);
      line.text += token;
      if (tag === 't') textOffset += token.length;
      children(e, (c) => walk(c, depth + 1));
      if (color && color !== 'none' && line.text.length > start.offset) {
        if (highlight && highlight.end.offset !== start.offset) flush();
        highlight = { color, start: highlight?.start ?? start, end: here() };
      }
    }
    walk(p, 0);
    flush();
  }
  contents?.finish(lines);
  onStory?.(part, paragraphs, lines);
  return lines;
}

function attachment(
  marker: Marker | undefined,
  stories: Map<string, WordLine[]>,
): Partial<FeedbackEntry> {
  if (!marker || marker.ambiguous) return {};
  const { start, end, point } = marker;
  const first = start ?? end ?? point;
  if (!first) return {};
  const lines = stories.get(first.part)!;
  if (
    start &&
    end &&
    start.part === end.part &&
    (start.paragraph < end.paragraph ||
      (start.paragraph === end.paragraph && start.offset < end.offset))
  ) {
    let quote = '';
    for (let n = start.paragraph; n <= end.paragraph && quote.length <= 4000; n++) {
      if (n > start.paragraph) quote += '\n';
      quote += lines[n - 1].text.slice(
        n === start.paragraph ? start.offset : 0,
        n === end.paragraph ? end.offset : undefined,
      );
    }
    if (quote.trim()) return { word: range(start, end), quote };
  }
  const { text } = lines[first.paragraph - 1];
  return {
    word: range(first),
    nearby: text.slice(Math.max(0, first.offset - 140), first.offset + 140),
  };
}

function commentParts(parts: Map<string, Uint8Array>) {
  const targets = new Map([
    ['comments', 'word/comments.xml'],
    ['commentsExtended', 'word/commentsExtended.xml'],
  ]);
  const rels = parts.get('word/_rels/document.xml.rels');
  if (rels) {
    for (const rel of Array.from(
      parseWordXml(decoder.decode(rels)).getElementsByTagNameNS('*', 'Relationship'),
    )) {
      const kind = rel.getAttribute('Type')?.split('/').pop();
      if (!kind || !targets.has(kind)) continue;
      const target = rel.getAttribute('Target');
      if (!target || rel.getAttribute('TargetMode') === 'External' || /[\\:#?]/.test(target))
        throw invalid();
      const path = target.startsWith('/') ? target.slice(1) : 'word/' + target;
      const resolved: string[] = [];
      for (const segment of path.split('/')) {
        if (segment === '..') {
          if (!resolved.pop()) throw invalid();
        } else if (segment && segment !== '.') resolved.push(segment);
      }
      targets.set(kind, resolved.join('/'));
    }
  }
  return targets;
}

/** Parse the source independently of the editor. This also runs in the Node Pi runtime. */
export function inspectWord(
  parts: Map<string, Uint8Array>,
  onlyFeedback = false,
  onStory?: OnStory,
) {
  const index = new FeedbackIndex({ format: 'docx', entries: [] });
  const marks = new FeedbackIndex({ format: 'docx', entries: [] });
  const markers = new Map<string, Marker>();
  const stories = new Map<string, WordLine[]>();
  const names = commentParts(parts);
  const main = parts.get(names.get('comments')!);
  const extended = parts.get(names.get('commentsExtended')!);
  if (!parts.has('word/document.xml')) throw invalid();
  const paths = [...parts.keys()]
    .filter((k) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const part of paths) {
    const xml = decoder.decode(parts.get(part));
    if (
      onlyFeedback &&
      !main &&
      !/<(?:[\w.-]+:)?(?:commentRangeStart|commentReference|ins|del|moveFrom|moveTo|[pr]PrChange|sectPrChange|highlight|instrText|fldSimple)\b/.test(
        xml,
      )
    )
      continue;
    stories.set(part, readStory(xml, part, markers, marks, onStory));
  }
  const comments: FeedbackEntry[] = [];
  const paraIds = new Map<string, FeedbackEntry>();
  const accounted = new Set<string>();
  if (main) {
    for (const e of descendants(parseWordXml(decoder.decode(main)), 'comment')) {
      if (comments.length >= 2000) {
        index.data.partial = true;
        break;
      }
      const id = idOf(e);
      const paragraphs = descendants(e, 'p');
      const marker = markers.get(id);
      const body = paragraphs.map((p) => inline(p)).join('\n');
      const entry: FeedbackEntry = {
        id: 'c-' + id,
        kind: 'comment',
        ...metadata(e),
        body,
        ...attachment(marker, stories),
        visual:
          !body.trim() ||
          descendants(e, 'drawing').length > 0 ||
          descendants(e, 'pict').length > 0 ||
          undefined,
      };
      if (marker?.ambiguous) index.data.partial = true;
      comments.push(entry);
      accounted.add(id);
      for (const p of paragraphs) {
        const para = p.getAttributeNS(w14, 'paraId');
        if (para) paraIds.set(para.toUpperCase(), entry);
      }
    }
  }
  if (extended) {
    for (const item of Array.from(
      parseWordXml(decoder.decode(extended)).getElementsByTagNameNS(w15, 'commentEx'),
    )) {
      const entry = paraIds.get(attr(item, 'paraId').toUpperCase());
      if (!entry) continue;
      const parent = attr(item, 'paraIdParent');
      if (parent) {
        entry.parentId = paraIds.get(parent.toUpperCase())?.id;
        if (!entry.parentId) index.data.partial = true;
      }
      if (yes(attr(item, 'done'))) entry.resolved = true;
    }
  }
  for (const key of markers.keys()) if (!accounted.has(key)) index.data.partial = true;
  // Keep comments ahead of formatting marks if an unusually busy file hits the budget.
  for (const entry of comments) index.add(entry);
  for (const mark of marks.data.entries) index.add(mark);
  if (marks.data.partial) index.data.partial = true;
  const pathOrder = new Map(paths.map((s, i) => [s, i]));
  index.data.entries.sort((a, b) => {
    const x = a.word,
      y = b.word;
    if (!x || !y) return Number(!x) - Number(!y);
    return (
      pathOrder.get(x.part)! - pathOrder.get(y.part)! ||
      x.paragraph - y.paragraph ||
      x.offset - y.offset ||
      Number(a.kind !== 'comment') - Number(b.kind !== 'comment')
    );
  });
  return { feedback: index.data, stories, markers, commentFiles: [...names.values()] };
}

/**
 * The editor has already accepted the edits. For a simple, fully marked run,
 * preserve the source XML byte for byte outside its text. Never move a marker
 * or rewrite a mixed run. An uncertain offset falls back to the full serializer.
 */
export function patchMarkedText(bytes: Uint8Array, changes: Map<string, string>) {
  if (!changes.size || bytes[0] === 0xef) return;
  const xml = decoder.decode(bytes);
  const source = parseWordXml(xml);
  const lines = [0];
  for (const hit of xml.matchAll(/\r\n?|\n/g)) lines.push(hit.index + hit[0].length);
  const patches: { start: number; end: number; text: string }[] = [];
  const names = new Set<string>();
  const following = (e: Element) => {
    let node = e.nextSibling;
    while (node?.nodeType === 3 && !node.textContent?.trim()) node = node.nextSibling;
    return node?.nodeType === 1 ? (node as Element) : undefined;
  };
  for (const start of descendants(source, 'commentRangeStart')) {
    const key = 'c-' + idOf(start);
    const replacement = changes.get(key);
    if (replacement === undefined) continue;
    if (
      names.has(key) ||
      !replacement.trim() ||
      /[\p{Cs}\x00-\x1f\ufffc\ufffe\uffff]/u.test(replacement)
    )
      return;
    names.add(key);
    const p = start.parentNode as Element;
    const parent = p.parentNode as Element;
    if (p.localName !== 'p' || parent.localName !== 'body' || !isWord(p) || !isWord(parent)) return;
    const run = following(start);
    if (!run || !isWord(run) || run.localName !== 'r') return;
    const end = following(run);
    if (!end || !isWord(end) || end.localName !== 'commentRangeEnd' || idOf(end) !== idOf(start))
      return;
    const nodes: Element[] = [];
    children(run, (child) => nodes.push(child));
    if (nodes.length === 2 && isWord(nodes[0]) && nodes[0].localName === 'rPr') nodes.shift();
    const t = nodes[0],
      node = t?.firstChild;
    if (
      nodes.length !== 1 ||
      !isWord(t) ||
      t.localName !== 't' ||
      node?.nodeType !== 3 ||
      node.nextSibling ||
      !node.lineNumber ||
      !node.columnNumber ||
      !node.textContent
    )
      return;
    if (
      replacement.trim() !== replacement &&
      t.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'space') !== 'preserve'
    )
      return;
    const from = lines[node.lineNumber - 1] + node.columnNumber - 1;
    const to = xml.indexOf('<', from);
    const raw = xml.slice(from, to);
    if (
      !Number.isSafeInteger(from) ||
      from <= 0 ||
      xml[from - 1] !== '>' ||
      to <= from ||
      !xml.startsWith('</' + t.tagName + '>', to) ||
      raw.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&') !==
        node.textContent
    )
      return;
    patches.push({
      start: from,
      end: to,
      text: replacement.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    });
  }
  if (names.size !== changes.size) return;
  const result: string[] = [];
  let cursor = 0;
  for (const patch of patches) {
    if (patch.start < cursor) return;
    result.push(xml.slice(cursor, patch.start), patch.text);
    cursor = patch.end;
  }
  result.push(xml.slice(cursor));
  return new TextEncoder().encode(result.join(''));
}

/** Repair the editor's misplaced range end only at a proven, existing reference.
 * Never duplicate a reference, rewrite text or create an anchor for a point note. */
export function moveEndsToReferences(xml: Uint8Array, ids: Set<string>) {
  const document = parseWordXml(decoder.decode(xml));
  const remaining = new Set(ids);
  for (const p of descendants(document, 'p')) {
    const ends = new Map<string, Element>();
    const refs = new Map<string, Element>();
    let first: Element | undefined;
    children(p, (node) => {
      if (isWord(node) && node.localName === 'commentRangeEnd') {
        ends.set(idOf(node), node);
        first = undefined;
        return;
      }
      let ref: Element | undefined;
      if (isWord(node) && node.localName === 'r') {
        children(node, (child) => {
          if (isWord(child) && child.localName === 'commentReference') ref = child;
        });
      }
      if (!ref || inline(node)) {
        first = undefined;
        return;
      }
      first ??= node;
      refs.set(idOf(ref), first);
    });
    for (const [id, end] of ends) {
      const ref = refs.get(id);
      if (remaining.has(id) && ref) {
        p.insertBefore(end, ref);
        remaining.delete(id);
      }
    }
  }
  if (remaining.size) throw invalid();
  return new TextEncoder().encode(new XMLSerializer().serializeToString(document));
}
