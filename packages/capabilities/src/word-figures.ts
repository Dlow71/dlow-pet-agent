import { readWordParts } from './word-parts';
import { numberedCaption } from '../../contracts/src/numbered-objects';
import type { Element } from '@xmldom/xmldom';
import { parseWordXml } from './word-feedback';

const imageRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const body = 'word/document.xml';
const relationships = 'word/_rels/document.xml.rels';
const invalid = () => new Error('Cannot read the document figures');
const decoder = new TextDecoder('utf-8', { fatal: true });
const nodes = (el: Element, tag: string) => Array.from(el.getElementsByTagNameNS('*', tag));
const single = (el: Element, tag: string) => {
  const found = nodes(el, tag);
  return found.length === 1 ? found[0] : undefined;
};
const hidden = (el: Element) =>
  ['vanish', 'webHidden', 'specVanish', 'del', 'moveFrom', 'AlternateContent'].some(
    (name) => nodes(el, name).length > 0,
  );

// Inline, uncropped PNG/JPEG originals only. Never list the archive's raw
// media directory. It can contain deleted figures, masks, thumbnails or the
// uncropped version of a screenshot. Ignore floats, transforms and links.
function ordinaryPicture(p: Element) {
  if ((p.parentNode as Element)?.localName !== 'body' || hidden(p)) return;
  const inline = single(p, 'inline');
  if (!inline || nodes(p, 'drawing').length !== 1 || nodes(p, 'AlternateContent').length) return;
  const blip = single(inline, 'blip'),
    pic = single(inline, 'pic');
  if (!pic || !blip || !pic.contains(blip) || blip.hasAttributeNS(imageRel, 'link')) return;
  if (nodes(inline, 'docPr').some((el) => /^(?:1|true|on)$/i.test(el.getAttribute('hidden') ?? '')))
    return;
  if (nodes(blip, '*').some((el) => !['ext', 'extLst', 'useLocalDpi'].includes(el.localName ?? '')))
    return;
  if (
    nodes(pic, 'prstGeom').some((el) => el.getAttribute('prst') !== 'rect') ||
    nodes(pic, 'custGeom').length
  )
    return;
  if (
    nodes(pic, 'srcRect').some((el) =>
      ['t', 'b', 'l', 'r'].some((key) => !/^0?%?$/.test(el.getAttribute(key) ?? '')),
    )
  )
    return;
  if (
    nodes(pic, 'xfrm').some((el) =>
      ['rot', 'flipH', 'flipV'].some((k) => !/^(?:0|false|off)?$/i.test(el.getAttribute(k) ?? '')),
    )
  )
    return;
  return blip.getAttributeNS(imageRel, 'embed') || undefined;
}
function caption(p: Element | undefined) {
  if (!p || hidden(p) || (p.parentNode as Element)?.localName !== 'body') return '';
  const text = nodes(p, 't')
    .map((t) => t.textContent)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return numberedCaption(text, 'figure') ||
    (text.length <= 200 && /^(?:图表?|Fig(?:ure)?\.?)\s*[A-Z](?=\s|$|[:：])/i.test(text))
    ? text
    : '';
}
export function wordFigures(bytes: Uint8Array, at: number | { paragraph: number } = 0, limit = 6) {
  if (
    (typeof at === 'number'
      ? !Number.isSafeInteger(at) || at < 0
      : !Number.isSafeInteger(at?.paragraph) || at.paragraph < 1) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 6
  )
    throw invalid();
  const xml = readWordParts(bytes, new Set([body, relationships]));
  if (!xml[body]) throw invalid();
  const targets = new Map<string, string>();
  if (xml[relationships]) {
    const rels = parseWordXml(decoder.decode(xml[relationships])).documentElement!;
    for (const r of nodes(rels, 'Relationship')) {
      const id = r.getAttribute('Id'),
        target = r.getAttribute('Target');
      if (
        !id ||
        !target ||
        r.getAttribute('Type') !== imageRel + '/image' ||
        (r.getAttribute('TargetMode') || 'Internal') !== 'Internal'
      )
        continue;
      if (!/^(?:\/word\/)?media\/[^\/\\?#:\x00-\x1f]+\.(?:png|jpe?g)$/i.test(target)) continue;
      if (targets.has(id)) throw invalid();
      targets.set(id, target.startsWith('/') ? target.slice(1) : 'word/' + target);
    }
  }
  const doc = parseWordXml(decoder.decode(xml[body])).documentElement!;
  const paragraphs = Array.from(doc.getElementsByTagNameNS(doc.namespaceURI, 'p'));
  if (paragraphs.length > 50000) throw invalid();
  const figures: { paragraph: number; caption: string; path: string }[] = [];
  const drawings = new Set<Element>();
  for (const drawing of nodes(doc, 'drawing')) {
    let p = drawing.parentNode as Element | null;
    while (p && p.localName !== 'p') p = p.parentNode as Element | null;
    if (p) drawings.add(p);
  }
  for (const [i, p] of paragraphs.entries()) {
    if (!drawings.has(p)) continue;
    const id = ordinaryPicture(p);
    const path = id && targets.get(id);
    if (path) figures.push({ paragraph: i + 1, path, caption: caption(paragraphs[i + 1]) });
  }
  // Source ordinals and gallery positions differ after filtering. A request
  // for an unsupported drawing must never return the next eligible image.
  const start =
    typeof at === 'number' ? at : figures.findIndex((item) => item.paragraph === at.paragraph);
  const page = start < 0 ? [] : figures.slice(start, start + (typeof at === 'number' ? limit : 1));
  const media: Record<string, Uint8Array> = page.length
    ? readWordParts(bytes, new Set(page.map((p) => p.path)))
    : {};
  const items = page.flatMap(({ paragraph, caption, path }, i) =>
    media[path] ? [{ position: start + i, paragraph, caption, bytes: media[path] }] : [],
  );
  return {
    items,
    total: figures.length,
    skipped: drawings.size > figures.length || items.length < page.length,
  };
}
