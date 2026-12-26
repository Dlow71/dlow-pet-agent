import type { Element as XmlElement } from '@xmldom/xmldom';
import { CHART, chartSeries } from './chart-data';
import { posix } from 'node:path';
import { parse, elements, inlineTextNodes } from './office-xml';

export const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PRESENTATION = 'http://schemas.openxmlformats.org/presentationml/2006/main';
type Parts = Map<string, Uint8Array>;

export function links(
  parts: Parts,
  from: string,
  kind: 'slide' | 'notesSlide' | 'chart' | 'package',
) {
  const folder = posix.dirname(from);
  const xml = parts.get(posix.join(folder, '_rels', posix.basename(from) + '.rels'));
  const map = new Map<string, string>();
  if (!xml) return map;
  const expected = {
    slide: /^ppt\/slides\/[^/]+\.xml$/,
    notesSlide: /^ppt\/notesSlides\/[^/]+\.xml$/,
    chart: /^ppt\/charts\/[^/]+\.xml$/,
    package: /^ppt\/embeddings\/[^/]+\.xlsx$/,
  }[kind];
  for (const link of elements(parse(xml), '*', 'Relationship')) {
    if (link.getAttribute('Type') !== REL + '/' + kind) continue;
    const id = link.getAttribute('Id');
    const raw = link.getAttribute('Target') ?? '';
    const path = posix.normalize(raw.startsWith('/') ? raw.slice(1) : posix.join(folder, raw));
    if (
      !id ||
      map.has(id) ||
      !expected.test(path) ||
      !parts.has(path) ||
      (link.getAttribute('TargetMode') || 'Internal') !== 'Internal'
    )
      throw new Error(
        'Invalid ' + (kind === 'notesSlide' ? 'speaker notes' : kind) + ' relationship',
      );
    map.set(id, path);
  }
  return map;
}

// Presentation order, file names and notes numbers can all differ after
// rearranging slides. Follow each relationship, including after a round trip.
export function presentationParts(parts: Parts, includeNotes: boolean) {
  const master = 'ppt/presentation.xml';
  const order = elements(parse(parts.get(master)!), PRESENTATION, 'sldId');
  const targets = links(parts, master, 'slide');
  const used = new Set<string>();
  return order.map((entry, index) => {
    const path = targets.get(entry.getAttributeNS(REL, 'id') ?? '');
    if (!path || used.has(path)) throw new Error('Slide relationship is missing or duplicated');
    used.add(path);
    const notes = includeNotes ? [...links(parts, path, 'notesSlide').values()] : [];
    if (notes.length > 1 || (notes[0] && used.has(notes[0])))
      throw new Error('Ambiguous speaker notes relationship');
    if (notes[0]) used.add(notes[0]);
    return { slide: index + 1, path, notes: notes[0] };
  });
}

export function speakerParagraph(p: XmlElement) {
  for (let parent = p.parentNode; parent?.nodeType === 1; parent = parent.parentNode) {
    const shape = parent as XmlElement;
    if (shape.localName !== 'sp' || shape.namespaceURI !== PRESENTATION) continue;
    const ph = elements(shape, PRESENTATION, 'ph')[0];
    return !ph || ph.getAttribute('type') === 'body';
  }
  return false;
}

export function* presentationText(parts: Parts, includeNotes: boolean) {
  for (const { slide, path, notes } of presentationParts(parts, includeNotes)) {
    const slideXml = parse(parts.get(path)!);
    const hidden = /^(?:0|false|off)$/i.test(slideXml.documentElement?.getAttribute('show') ?? '');
    for (const part of [path, notes]) {
      if (!part) continue;
      const document = part === path ? slideXml : parse(parts.get(part)!);
      for (const [paragraph, element] of elements(document, DRAWING, 'p').entries()) {
        if (part === notes && !speakerParagraph(element)) continue;
        const text = inlineTextNodes(element, DRAWING)
          .map((node) => node.textContent)
          .join('');
        if (text.trim())
          yield {
            part,
            paragraph,
            text,
            slide,
            ...(hidden ? { hidden: true } : {}),
            ...(part === notes ? { kind: 'speakerNote' as const } : {}),
          };
      }
    }
    const charts = elements(slideXml, CHART, 'chart');
    if (charts.length) {
      // A single invalid chart must not discard the other charts on a slide.
      // Yield bounded chunks as the caller consumes them. The overall text
      // limit then applies before a very large chart can fill memory.
      const warning = {
        slide,
        part: path,
        kind: 'unreadableChart' as const,
        warning: 'Chart cache incomplete or unsupported',
        ...(hidden ? { hidden: true } : {}),
      };
      let paths;
      try {
        paths = links(parts, path, 'chart');
      } catch {
        yield warning;
        continue;
      }
      const seen = new Set<string>();
      for (const c of charts) {
        const part = paths.get(c.getAttributeNS(REL, 'id') ?? '');
        if (!part) {
          yield warning;
          continue;
        }
        if (seen.has(part)) continue;
        seen.add(part);
        try {
          for (const series of chartSeries(parts.get(part)!))
            yield { ...series, part, slide, ...(hidden ? { hidden: true } : {}) };
        } catch {
          yield warning;
        }
      }
    }
  }
}
