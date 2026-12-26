import type { Document, Element } from '@xmldom/xmldom';
import { parseWordXml } from './word-feedback';
import {
  type FormatKey,
  type WordFormat,
  fonts,
  indents,
  lines,
  validProperty,
} from './word-format-options';

export const wordNS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const decoder = new TextDecoder('utf-8', { fatal: true });
type El = Element | undefined;
export function child(parent: El, name: string) {
  for (let c = parent?.firstChild; c; c = c.nextSibling) {
    const e = c as Element;
    if (e.nodeType === 1 && e.namespaceURI === parent?.namespaceURI && e.localName === name)
      return e;
  }
}
export const attr = (e: El, key: string) => e?.getAttributeNS(e.namespaceURI, key) ?? '';
const val = (node: El, name: string) => attr(child(node, name), 'val');
const truthy = (value: string) => /^(?:true|1|on)$/i.test(value);
const enabled = (el: Element) => !attr(el, 'val') || truthy(attr(el, 'val'));
const has = (node: El, key: string) => !!node?.hasAttributeNS(node.namespaceURI, key);
const number = (v: string, divisor: number) => (/^\d{1,9}$/.test(v) ? Number(v) / divisor : NaN);
const all = (parent: Element, name: string) =>
  Array.from(parent.getElementsByTagNameNS(parent.namespaceURI, name));

export type WordLayout = {
  format: WordFormat;
  styleId?: string;
  mixed?: FormatKey[];
  formatBlocked?: string;
  partial?: boolean;
};
type Settings = {
  format: WordFormat;
  partial?: boolean;
  blocked?: string;
  hanging?: boolean;
  charIndent?: boolean;
};

// Only report the properties we can resolve. Theme fonts, table styles and
// scripts can change actual glyphs. Never substitute a guessed font.
function property(settings: Settings, key: FormatKey, value: unknown) {
  if (validProperty(key, value)) Object.assign(settings.format, { [key]: value });
  else {
    delete settings.format[key];
    settings.partial = true;
  }
}
function runSettings(node: El, out: Settings) {
  if (!node) return;
  const f = child(node, 'rFonts');
  if (f) {
    if (has(f, 'eastAsiaTheme') || has(f, 'eastAsia'))
      property(out, 'eastAsia', has(f, 'eastAsiaTheme') ? undefined : attr(f, 'eastAsia'));
    const ascii = attr(f, 'ascii'),
      ansi = attr(f, 'hAnsi');
    if (ascii || ansi || has(f, 'asciiTheme') || has(f, 'hAnsiTheme'))
      property(
        out,
        'latin',
        ascii && ascii === ansi && !has(f, 'asciiTheme') && !has(f, 'hAnsiTheme')
          ? ascii
          : undefined,
      );
  }
  if (child(node, 'sz')) property(out, 'sizePt', number(val(node, 'sz'), 2));
  if (
    ['vanish', 'webHidden', 'rtl', 'cs'].some((k) => {
      const e = child(node, k);
      return e && enabled(e);
    })
  )
    out.blocked = 'special-run';
}
function paragraphSettings(node: El, out: Settings) {
  if (!node) return;
  if (child(node, 'jc')) property(out, 'align', val(node, 'jc'));
  const spacing = child(node, 'spacing');
  if (spacing) {
    for (const side of ['before', 'after'] as const) {
      const k = side === 'before' ? 'beforePt' : 'afterPt';
      if (has(spacing, side + 'Lines') || truthy(attr(spacing, side + 'Autospacing')))
        property(out, k, undefined);
      else if (has(spacing, side)) property(out, k, number(attr(spacing, side), 20));
    }
    if (has(spacing, 'line') || has(spacing, 'lineRule')) {
      const line = attr(spacing, 'line'),
        rule = attr(spacing, 'lineRule') || 'auto';
      for (const k of lines) delete out.format[k];
      if (rule === 'auto') property(out, 'lineMultiple', number(line, 240));
      else if (rule === 'exact' || rule === 'atLeast')
        property(out, rule === 'exact' ? 'lineExactPt' : 'lineAtLeastPt', number(line, 20));
      else out.partial = true;
    }
  }
  const ind = child(node, 'ind');
  if (ind) {
    if (has(ind, 'hanging') || has(ind, 'hangingChars')) {
      out.hanging = true;
      out.partial = true;
      for (const k of indents) delete out.format[k];
    }
    if (has(ind, 'firstLine') || has(ind, 'firstLineChars')) {
      for (const k of indents) delete out.format[k];
      const chars = has(ind, 'firstLineChars');
      if (chars) out.charIndent = true;
      if (!out.hanging)
        property(
          out,
          chars ? 'firstLineChars' : 'firstLinePt',
          number(attr(ind, chars ? 'firstLineChars' : 'firstLine'), chars ? 100 : 20),
        );
    }
  }
  if (child(node, 'numPr') || child(node, 'framePr') || child(node, 'bidi'))
    out.blocked = 'list-or-frame';
}
function copy(input: Settings): Settings {
  return { ...input, format: { ...input.format } };
}

// Read the style hierarchy once per used style. Avoid resolving XML for
// every keystroke, and bound malformed or circular basedOn chains.
function styleResolver(bytes: Uint8Array | undefined) {
  const styles = new Map<string, Element>();
  const defaults: Settings = { format: {} };
  let normal = '';
  if (bytes) {
    if (bytes.length > 4 * 1024 * 1024)
      throw new Error('Word styles too large for layout inspection');
    const root = parseWordXml(decoder.decode(bytes)).documentElement!;
    const base = child(root, 'docDefaults');
    paragraphSettings(child(child(base, 'pPrDefault'), 'pPr'), defaults);
    runSettings(child(child(base, 'rPrDefault'), 'rPr'), defaults);
    for (const e of all(root, 'style')) {
      const id = attr(e, 'styleId');
      if (!id || id.length > 256) continue;
      if (styles.size >= 10000 || styles.has(id))
        throw new Error('Ambiguous or excessive Word styles');
      styles.set(id, e);
      if (attr(e, 'type') === 'paragraph' && truthy(attr(e, 'default'))) normal = id;
    }
  }
  const cache = new Map<string, Settings>();
  function resolve(id: string) {
    const known = cache.get(id);
    if (known) return copy(known);
    const out = copy(defaults);
    const stack: Element[] = [];
    for (let key = id; key;) {
      const style = styles.get(key);
      if (
        !style ||
        attr(style, 'type') !== 'paragraph' ||
        stack.includes(style) ||
        stack.length >= 32
      ) {
        out.partial = true;
        out.blocked = 'unresolved-style';
        break;
      }
      stack.push(style);
      key = val(style, 'basedOn');
    }
    for (const style of stack.reverse()) {
      paragraphSettings(child(style, 'pPr'), out);
      runSettings(child(style, 'rPr'), out);
    }
    cache.set(id, out);
    return copy(out);
  }
  return { normal, resolve };
}
export function textRuns(p: Element) {
  return all(p, 'r').filter(
    (r) =>
      !!child(r, 't') &&
      Array.from(r.getElementsByTagNameNS(p.namespaceURI, 't')).some(
        (t) => !!t.textContent?.trim(),
      ),
  );
}

// Only apply a patch to plain body paragraphs. Preserve standalone comments,
// bookmarks and proofing marks. Reject nested structures and previous edits.
function complex(p: Element) {
  if (
    p.namespaceURI !== wordNS ||
    p.parentNode?.nodeName.split(':').pop() !== 'body' ||
    (p.parentNode as Element)?.namespaceURI !== p.namespaceURI
  )
    return 'nested-or-strict';
  for (const node of Array.from(p.getElementsByTagNameNS('*', '*'))) {
    if (node.namespaceURI !== wordNS) return 'embedded-content';
    const name = node.localName!;
    if (
      name.endsWith('Change') ||
      [
        'sectPr',
        'ins',
        'del',
        'moveFrom',
        'moveTo',
        'rStyle',
        'hyperlink',
        'sdt',
        'customXml',
        'smartTag',
        'instrText',
        'fldSimple',
        'fldChar',
        'drawing',
        'pict',
        'object',
        'sym',
        'footnoteReference',
        'endnoteReference',
        'tab',
        'br',
        'cr',
        'permStart',
        'permEnd',
      ].includes(name)
    ) {
      // Comment references commonly use a character style on a non-text run.
      if (name === 'rStyle' && child(node.parentNode?.parentNode as Element, 'commentReference'))
        continue;
      return 'field-or-rich-content';
    }
  }
}
export function layoutReader(styles: Uint8Array | undefined) {
  const { normal, resolve } = styleResolver(styles);
  return (p: Element, inField = false) => {
    const pr = child(p, 'pPr');
    const style = val(pr, 'pStyle') || normal;
    const out = resolve(style);
    const inheritedChars = out.charIndent;
    paragraphSettings(pr, out);
    const runs = textRuns(p);
    const mixed = new Set<FormatKey>();
    const merged: WordFormat = { ...out.format };
    let blocked = inField ? 'field' : complex(p) || out.blocked;
    let firstSize: number | undefined;
    for (const [i, run] of runs.entries()) {
      const current = copy(out);
      const rpr = child(run, 'rPr');
      const character = val(rpr, 'rStyle');
      if (character) {
        for (const key of fonts) delete current.format[key];
        current.partial = true;
      }
      runSettings(rpr, current);
      if (i === 0) firstSize = current.format.sizePt;
      if (current.partial) out.partial = true;
      if (current.blocked) blocked ??= current.blocked;
      for (const k of fonts) {
        const value = current.format[k];
        if (i === 0) {
          if (value === undefined) delete merged[k];
          else Object.assign(merged, { [k]: value });
        } else if (merged[k] !== value) mixed.add(k);
      }
    }
    for (const k of mixed) delete merged[k];
    if (!runs.length) blocked ??= 'empty';
    const info: WordLayout = {
      format: merged,
      ...(style ? { styleId: style.slice(0, 128) } : {}),
      ...(out.partial || blocked ? { partial: true } : {}),
      ...(mixed.size ? { mixed: [...mixed] } : {}),
      ...(blocked ? { formatBlocked: blocked } : {}),
    };
    return { info, runs, hanging: out.hanging, inheritedChars, firstSize };
  };
}

// A TOC or a REF can begin on one line and end several paragraphs later.
// Never style a field result simply because that particular line has no marker.
export function fieldParagraphs(doc: Document) {
  const active = new Set<Element>();
  const root = doc.documentElement!;
  let depth = 0;
  for (const node of Array.from(root.getElementsByTagNameNS(root.namespaceURI, '*'))) {
    if (node.localName === 'p' && depth > 0) active.add(node);
    if (node.localName !== 'fldChar') continue;
    const type = attr(node, 'fldCharType');
    if (type === 'begin') depth++;
    if (type === 'end') depth = Math.max(0, depth - 1);
  }
  return active;
}
export function pageSections(doc: Document) {
  const list = all(doc.documentElement!, 'sectPr').filter((e) => {
    const parent = e.parentNode as Element;
    return (
      parent.localName === 'body' ||
      (parent.localName === 'pPr' &&
        (parent.parentNode?.parentNode as Element)?.localName === 'body')
    );
  });
  return {
    count: list.length,
    sections: list.slice(0, 16).map((s, i) => {
      const size = child(s, 'pgSz'),
        m = child(s, 'pgMar');
      const mm = (el: El, k: string) => {
        const twips = attr(el, k);
        return /^-?\d{1,7}$/.test(twips)
          ? Math.round((Number(twips) * 25.4) / 144) / 10
          : undefined;
      };
      return {
        index: i,
        widthMm: mm(size, 'w'),
        heightMm: mm(size, 'h'),
        topMm: mm(m, 'top'),
        bottomMm: mm(m, 'bottom'),
        leftMm: mm(m, 'left'),
        rightMm: mm(m, 'right'),
        gutterMm: mm(m, 'gutter'),
      };
    }),
  };
}
