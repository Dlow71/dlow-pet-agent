import type { Element as XmlElement } from '@xmldom/xmldom';
import { fieldParagraphs, layoutReader, pageSections } from './word-layout';
import type { DocumentBlock } from './document-page';
import { elements, parse } from './office-xml';
import { inspectWord } from './word-feedback';

type El = XmlElement | undefined;
function attr(node: El, name: string) {
  return node?.getAttributeNS(node.namespaceURI, name) ?? '';
}
function child(node: El, name: string): El {
  for (let c = node?.firstChild; c; c = c.nextSibling) {
    if (c.nodeType !== 1) continue;
    const e = c as XmlElement;
    if (e.namespaceURI === node?.namespaceURI && e.localName === name) return e;
  }
}
const val = (node: El, key: string) => attr(child(node, key), 'val');
const heading = (value: string) => (/^[0-9]$/.test(value) ? Number(value) + 1 : undefined);
const paragraphStyle = (style: string) => {
  const name = style.replace(/\s+/g, '');
  const level = /^(?:heading|标题|標題)([1-9])$/i.exec(name);
  if (level) return { kind: 'heading', level: Number(level[1]) };
  if (/^(?:title|标题|標題)$/i.test(name)) return { kind: 'title' };
  if (/^(?:caption|题注|標號|題注)$/i.test(name)) return { kind: 'caption' };
};
type Style = { kind: string; level?: number };

// Resolve paragraph outline levels once, including localized names and custom
// styles based on a heading. Level 9 in OOXML explicitly means body text.
function styles(bytes?: Uint8Array) {
  const styles = new Map<string, { basedOn: string; role?: Style; explicit: boolean }>();
  if (bytes) {
    const doc = parse(bytes);
    for (const style of elements(doc, doc.documentElement!.namespaceURI!, 'style')) {
      if (attr(style, 'type') !== 'paragraph') continue;
      const id = attr(style, 'styleId');
      if (!id || id.length > 256 || styles.size >= 10000) continue;
      const n = heading(val(child(style, 'pPr'), 'outlineLvl'));
      const derived = paragraphStyle(val(style, 'name')) ?? paragraphStyle(id);
      const role =
        derived?.kind === 'title' || derived?.kind === 'caption'
          ? derived
          : n === undefined
            ? derived
            : n < 10
              ? { kind: 'heading', level: n }
              : undefined;
      styles.set(id, { basedOn: val(style, 'basedOn'), role, explicit: n !== undefined });
    }
  }
  const lookup = new Map<string, Style | undefined>();
  return (p: XmlElement): Style | undefined => {
    const pr = child(p, 'pPr'),
      id = val(pr, 'pStyle');
    const n = heading(val(pr, 'outlineLvl'));
    if (n !== undefined) return n < 10 ? { kind: 'heading', level: n } : undefined;
    if (!id) return;
    if (lookup.has(id)) return lookup.get(id);
    let key = id;
    let value: Style | undefined;
    for (let hops = 0; key && hops < 32; hops++) {
      const s = styles.get(key);
      if (!s || s.role || s.explicit) {
        value = s ? s.role : paragraphStyle(key);
        break;
      }
      key = s.basedOn;
    }
    lookup.set(id, value);
    return value;
  };
}

// Physical cell coordinates preserve gridBefore and horizontal spans. A
// vertical merge continuation is never silently attributed to a new row.
function tables(paragraph: XmlElement) {
  const doc = paragraph.ownerDocument!,
    ns = paragraph.namespaceURI!;
  const locations = new Map<XmlElement, DocumentBlock>();
  let number = 0;
  const grid = (s: string, min: number) => (/^\d{1,5}$/.test(s) ? Math.max(min, Number(s)) : min);
  for (const tbl of elements(doc, ns, 'tbl')) {
    const table = ++number;
    let row = 0;
    for (let tr = tbl.firstChild; tr; tr = tr.nextSibling) {
      const r = tr as XmlElement;
      if (tr.nodeType !== 1 || r.localName !== 'tr' || r.namespaceURI !== ns) continue;
      row++;
      let column = grid(val(child(r, 'trPr'), 'gridBefore'), 0) + 1;
      for (let tc = tr.firstChild; tc; tc = tc.nextSibling) {
        const cell = tc as XmlElement;
        if (tc.nodeType !== 1 || cell.localName !== 'tc' || cell.namespaceURI !== ns) continue;
        const props = child(cell, 'tcPr');
        const span = grid(val(props, 'gridSpan'), 1);
        const merged = child(props, 'vMerge');
        locations.set(cell, {
          table,
          row,
          column,
          ...(span > 1 ? { colSpan: span } : {}),
          ...(merged
            ? { verticalMerge: attr(merged, 'val') === 'restart' ? 'start' : 'continued' }
            : {}),
        });
        column += span;
      }
    }
  }
  return locations;
}

export function wordIndex(
  parts: Map<string, Uint8Array>,
  includeNotes: boolean,
  withLayout = false,
) {
  const reader = withLayout ? layoutReader(parts.get('word/styles.xml')) : undefined;
  let layout: ReturnType<typeof pageSections> | undefined;
  const blocks: DocumentBlock[] = [];
  const style = styles(parts.get('word/styles.xml'));
  const { feedback } = inspectWord(parts, false, (part, paragraphs, lines) => {
    if (!paragraphs.length) return;
    const noteKind =
      part === 'word/footnotes.xml'
        ? 'footnote'
        : part === 'word/endnotes.xml'
          ? 'endnote'
          : undefined;
    if (noteKind && !includeNotes) return;
    const main = reader && part === 'word/document.xml';
    const doc = paragraphs[0].ownerDocument!;
    const fields = main ? fieldParagraphs(doc) : undefined;
    if (main) layout = pageSections(doc);
    const positions = tables(paragraphs[0]);
    const ns = paragraphs[0].namespaceURI!;
    for (const [paragraph, p] of paragraphs.entries()) {
      const { text } = lines[paragraph];
      let cell: DocumentBlock | undefined;
      let noteId: string | undefined;
      if (noteKind || positions.size) {
        for (let node = p.parentNode; node && node.nodeType === 1; node = node.parentNode) {
          const parent = node as XmlElement;
          cell ??= positions.get(parent);
          if (noteKind && parent.namespaceURI === ns && parent.localName === noteKind) {
            if (!attr(parent, 'type') || attr(parent, 'type') === 'normal')
              noteId = attr(parent, 'id');
            break;
          }
          if (cell && !noteKind) break;
        }
      }
      if (noteKind && !noteId) continue;
      const figures = elements(p, '*', 'docPr')
        .slice(0, 12)
        .map((n) =>
          (
            n.getAttribute('descr') ||
            n.getAttribute('title') ||
            n.getAttribute('name') ||
            ''
          ).slice(0, 320),
        );
      if (!text.trim() && !figures.length) continue;
      const refs = includeNotes
        ? ['footnote', 'endnote'].flatMap((kind) =>
            elements(p, ns, kind + 'Reference')
              .slice(0, 64)
              .map((n) => ({ kind, id: attr(n, 'id') })),
          )
        : [];
      blocks.push({
        part,
        paragraph,
        ...(text ? { text } : {}),
        ...(noteKind ? { kind: noteKind, noteId } : style(p)),
        ...cell,
        ...(lines[paragraph].contents
          ? {
              kind: 'contents',
              readOnly: true,
              ...(lines[paragraph].contents?.target
                ? { targetParagraph: lines[paragraph].contents!.target! - 1 }
                : {}),
            }
          : {}),
        ...(main ? reader(p, fields!.has(p)).info : {}),
        ...(figures.length ? { figures } : {}),
        ...(refs.length ? { references: refs } : {}),
      });
      if (blocks.length > 10000) throw new Error('Document contains more than 10000 text blocks');
    }
  });
  return { blocks, feedback, layout };
}
