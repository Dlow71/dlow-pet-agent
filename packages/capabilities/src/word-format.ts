import { createHash } from 'node:crypto';
import type { Element } from '@xmldom/xmldom';
import { inspectWord } from './word-feedback';
import { child, fieldParagraphs, layoutReader, wordNS } from './word-layout';
import {
  formatKeys,
  fonts,
  indents,
  lines,
  validProperty,
  type FormatKey,
  type FormatRequest,
  type WordFormat,
} from './word-format-options';
import { elements, parse, serialized } from './office-xml';

const body = 'word/document.xml';
const pOrder =
  'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange'.split(
    ' ',
  );
const rOrder =
  'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange'.split(
    ' ',
  );
export const layoutId = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex').slice(0, 24);
const allowed = new Set<string>(formatKeys);

function validated(set: WordFormat) {
  if (!set || typeof set !== 'object' || Array.isArray(set))
    throw Error('Provide a paragraph format');
  const keys = Object.keys(set) as FormatKey[];
  if (!keys.length || keys.some((k) => !allowed.has(k) || !validProperty(k, set[k])))
    throw Error('Use supported paragraph properties and units');
  if ([lines, indents].some((group) => group.filter((k) => keys.includes(k)).length > 1))
    throw Error('Choose one line spacing and one indent unit per group');
  // Round once to Word units. The post-write check compares the stored value.
  return Object.fromEntries(
    keys.map((k) => {
      const value = set[k];
      if (typeof value !== 'number') return [k, value];
      const scale =
        k === 'lineMultiple' ? 240 : k === 'sizePt' ? 2 : k === 'firstLineChars' ? 100 : 20;
      return [k, Math.round(value * scale) / scale];
    }),
  ) as WordFormat;
}

function prefix(e: Element) {
  if (!e.prefix || e.lookupNamespaceURI(e.prefix) !== wordNS)
    throw Error('Unsupported Word namespace for formatting');
  return e.prefix + ':';
}
function ensure(parent: Element, name: string, order?: string[]) {
  const found = child(parent, name);
  if (found) return found;
  const node = parent.ownerDocument!.createElementNS(wordNS, prefix(parent) + name);
  // Property containers go first. Within a container preserve schema order,
  // existing unknown extensions, run contents and all review markers.
  let before = parent.firstChild;
  if (order) {
    const rank = order.indexOf(name);
    while (before) {
      const e = before as Element;
      if (e.nodeType === 1 && e.namespaceURI === wordNS && order.indexOf(e.localName!) > rank)
        break;
      before = before.nextSibling;
    }
  }
  parent.insertBefore(node, before);
  return node;
}
function write(e: Element, key: string, value: string | number) {
  e.setAttributeNS(wordNS, prefix(e) + key, String(value));
}
function erase(e: Element, key: string) {
  if (e.hasAttributeNS(wordNS, key)) e.removeAttributeNS(wordNS, key);
}
function patch(p: Element, runs: Element[], set: WordFormat, fallback?: number) {
  const part = (name: string) => ensure(ensure(p, 'pPr'), name, pOrder);
  if (set.align !== undefined) write(part('jc'), 'val', set.align);
  for (const side of ['before', 'after'] as const) {
    const value = side === 'before' ? set.beforePt : set.afterPt;
    if (value === undefined) continue;
    const s = part('spacing');
    erase(s, side + 'Lines');
    write(s, side + 'Autospacing', 0);
    write(s, side, Math.round(value * 20));
  }
  const line = set.lineMultiple ?? set.lineExactPt ?? set.lineAtLeastPt;
  if (line !== undefined) {
    const s = part('spacing');
    const rule =
      set.lineMultiple !== undefined ? 'auto' : set.lineExactPt !== undefined ? 'exact' : 'atLeast';
    write(s, 'line', Math.round(line * (rule === 'auto' ? 240 : 20)));
    write(s, 'lineRule', rule);
  }
  if (set.firstLinePt !== undefined || set.firstLineChars !== undefined) {
    const ind = part('ind');
    if (set.firstLineChars !== undefined) {
      // Word prefers the character value. Viewers supporting only twips
      // need its physical equivalent, measured in the first text run.
      write(ind, 'firstLineChars', Math.round(set.firstLineChars * 100));
      write(ind, 'firstLine', fallback!);
    } else {
      erase(ind, 'firstLineChars');
      write(ind, 'firstLine', Math.round(set.firstLinePt! * 20));
    }
  }
  if (!fonts.some((k) => set[k] !== undefined)) return;
  for (const run of runs) {
    const pr = ensure(run, 'rPr');
    if (set.eastAsia !== undefined) {
      const f = ensure(pr, 'rFonts', rOrder);
      erase(f, 'eastAsiaTheme');
      write(f, 'eastAsia', set.eastAsia);
    }
    if (set.latin !== undefined) {
      const f = ensure(pr, 'rFonts', rOrder);
      for (const name of ['ascii', 'hAnsi']) {
        erase(f, name + 'Theme');
        write(f, name, set.latin);
      }
    }
    if (set.sizePt !== undefined)
      write(ensure(pr, 'sz', rOrder), 'val', Math.round(set.sizePt * 2));
  }
}
export function formatWord(
  parts: Map<string, Uint8Array>,
  bytes: Uint8Array,
  request: FormatRequest,
) {
  if (layoutId(bytes) !== request.layoutId)
    throw Error('Word version changed. Read this target again with layout=true.');
  if (!Array.isArray(request.groups) || !request.groups.length || request.groups.length > 40)
    throw Error('Provide 1–40 formatting groups');
  const changes = new Map<number, WordFormat>();
  for (const group of request.groups) {
    const set = validated(group?.set);
    if (!Array.isArray(group.paragraphs) || !group.paragraphs.length)
      throw Error('Select zero-based body paragraph numbers');
    for (const n of group.paragraphs) {
      if (!Number.isSafeInteger(n) || n < 0 || changes.has(n))
        throw Error('Select each body paragraph once');
      changes.set(n, set);
      if (changes.size > 500) throw Error('Format at most 500 paragraphs in each copy');
    }
  }
  const reader = layoutReader(parts.get('word/styles.xml'));
  const doc = parse(parts.get(body)!);
  const paragraphs = elements(doc, wordNS, 'p');
  const fields = fieldParagraphs(doc);
  const tracked = parts.get('word/settings.xml');
  if (tracked) {
    const settings = parse(tracked).documentElement!;
    const mode = child(settings, 'trackRevisions');
    if (mode && !/^(false|off|0)$/i.test(mode.getAttributeNS(mode.namespaceURI, 'val') ?? ''))
      throw Error('Documents set to track revisions require manual formatting in Word');
  }
  const fallbacks = new Map<number, number>();
  const original = inspectWord(parts);
  if (original.feedback.partial) throw Error('Could not preserve review marks');
  let changed = 0,
    runs = 0;
  for (const [n, set] of changes) {
    const p = paragraphs[n];
    if (!p) throw Error('No body paragraph ' + n);
    const detail = reader(p, fields.has(p));
    const { info } = detail;
    if (info.formatBlocked)
      throw Error(
        'Choose a plain body paragraph. Paragraph ' +
          n +
          ' requires manual review (' +
          info.formatBlocked +
          ')',
      );
    if (
      (detail.hanging && indents.some((k) => set[k] !== undefined)) ||
      (detail.inheritedChars && set.firstLinePt !== undefined)
    )
      throw Error(
        'Keep the indent unit used by the style, or format the list manually. Paragraph ' + n,
      );
    if (info.mixed?.some((k) => set[k] !== undefined))
      throw Error('Paragraph ' + n + ' uses mixed font properties. Keep these or edit manually.');
    const actual: WordFormat = Object.fromEntries(
      Object.entries(set).filter(([k, v]) => info.format[k as FormatKey] !== v),
    );
    if (!Object.keys(actual).length) continue;
    runs += detail.runs.length;
    if (runs > 20000) throw Error('Select a shorter section');
    const chars =
      set.firstLineChars ??
      (actual.sizePt !== undefined && set.firstLinePt === undefined
        ? info.format.firstLineChars
        : undefined);
    if (chars !== undefined) {
      const size = set.sizePt ?? detail.firstSize;
      if (!size && chars)
        throw Error('Specify sizePt to convert a character indent for paragraph ' + n);
      if (chars * (size ?? 0) > 720)
        throw Error('First line indent is too large for paragraph ' + n);
      actual.firstLineChars = chars;
      fallbacks.set(n, Math.round(chars * (size ?? 0) * 20));
    }
    patch(p, detail.runs, actual, fallbacks.get(n));
    changed++;
  }
  if (!changed) throw Error('The selected paragraphs already match this format');
  parts.set(body, serialized(doc));
  // Reparse the exact XML that will be included in the new attachment, from
  // scratch. A formatting operation must preserve text and every review record.
  const invalid = () => new Error('Could not verify Word formatting and preserved content');
  const reopened = inspectWord(parts, false, (part, rows) => {
    if (part !== body) return;
    if (rows.length !== paragraphs.length) throw invalid();
    for (const [n, set] of changes) {
      const read = reader(rows[n]).info;
      const twips = fallbacks.get(n);
      if (
        twips !== undefined &&
        child(child(rows[n], 'pPr'), 'ind')?.getAttributeNS(wordNS, 'firstLine') !== String(twips)
      )
        throw invalid();
      if (Object.entries(set).some(([k, value]) => read.format[k as FormatKey] !== value))
        throw invalid();
    }
  });
  if (
    JSON.stringify(reopened.stories.get(body)) !== JSON.stringify(original.stories.get(body)) ||
    JSON.stringify(reopened.feedback) !== JSON.stringify(original.feedback)
  )
    throw invalid();
  return changed;
}
