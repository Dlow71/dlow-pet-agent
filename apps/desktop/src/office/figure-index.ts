import {
  foldLabel,
  numberedCaption,
  objectNumbers,
  type ObjectNumber,
} from '../../../../packages/contracts/src/numbered-objects';
import { wordParagraph, type Piece } from './document';
import { tableCell } from './research';

export type PaperObject = {
  caption: Piece;
  target: number;
  title: string;
  kind: ObjectNumber['kind'];
};
export type FigureLink = {
  key: string;
  number: string;
  label: string;
  objects: PaperObject[];
  uses: Piece[];
};

// A caption or its immediately following explanation often fits together
// with the picture. Only join neighboring source paragraphs, never a distant
// mention or a different image with the same label.
export function leadingPictureSource(pieces: Piece[], target: Piece) {
  const n = target.sourceParagraph;
  if (!n || target.contents || target.at.kind !== 'docx' || target.at.story !== 'body') return;
  const prev = wordParagraph(pieces, n - 1);
  if (!prev || prev.contents || prev.at.kind !== 'docx' || prev.at.story !== 'body') return;
  const preceding = prev.text.trim() === '\ufffc';
  const label = numberedCaption(preceding ? target.text : prev.text, 'figure');
  if (!label) return;
  if (!preceding) {
    let matched = false;
    for (const hit of objectNumbers(target.text.slice(0, 2000))) {
      if (hit.key === label.key) {
        matched = true;
        break;
      }
    }
    if (!matched) return;
  }
  const picture = preceding ? prev : wordParagraph(pieces, n - 2);
  if (
    picture?.at.kind === 'docx' &&
    picture.at.story === 'body' &&
    !picture.contents &&
    picture.text.trim() === '\ufffc'
  )
    return picture;
}
export function leadingPicture(pieces: Piece[], target: Piece) {
  const picture = leadingPictureSource(pieces, target);
  return picture?.at.kind === 'docx' ? picture.at.paragraph : undefined;
}

function adjacentObject(pieces: Piece[], i: number, mark: ObjectNumber): PaperObject | undefined {
  const caption = pieces[i];
  const ordinal = caption.sourceParagraph;
  if (!ordinal || caption.text.slice(0, mark.index).trim()) return;
  const before = mark.kind === 'figure';
  const next = pieces[i + (before ? -1 : 1)];
  const target = ordinal + (before ? -1 : 1);
  if (!next || next.contents || next.sourceParagraph !== target || next.at.kind !== 'docx') return;
  if (before ? next.at.story !== 'body' || next.text.trim() !== '\ufffc' : !tableCell(next)) return;
  const hit = numberedCaption(caption.text, mark.kind);
  if (hit?.key !== mark.key) return;
  return { caption, kind: mark.kind, target, title: hit.title };
}

// Scan only when the figures tab is opened. Neither the body of a table nor
// a generated table of contents is a second independent citation.
export function figureIndex(pieces: Piece[]) {
  const groups = new Map<string, FigureLink>();
  let budget = 2_000_000,
    hits = 6000;
  const links: FigureLink[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.contents || p.at.kind !== 'docx' || p.at.story !== 'body') continue;
    budget -= p.text.length;
    if (budget < 0) return { links, partial: true };
    if (!/[图圖表FfTtＦｆＴｔ]/u.test(p.text)) continue;
    const seen = new Set<string>();
    for (const hit of objectNumbers(p.text)) {
      if (--hits < 0) return { links, partial: true };
      if (seen.has(hit.key)) continue;
      seen.add(hit.key);
      let group = groups.get(hit.key);
      if (!group) {
        group = { key: hit.key, label: hit.label, number: hit.number, objects: [], uses: [] };
        groups.set(hit.key, group);
        links.push(group);
      }
      const item = adjacentObject(pieces, i, hit);
      if (item) {
        if (!group.objects.length) group.label = hit.label;
        group.objects.push(item);
      } else group.uses.push(p);
    }
  }
  return { links, partial: false };
}

export function matchingFigures(links: FigureLink[], query: string) {
  if (!query.trim()) return links;
  const compact = (s: string) => foldLabel(s).toLowerCase().replace(/\s+/gu, '');
  const terms = compact(query);
  const id = objectNumbers(query.trim()).next().value as ObjectNumber | undefined;
  const rest = id?.index === 0 ? compact(query.trim().slice(id.label.length)) : terms;
  const matches = new Map<Piece, boolean>();
  const match = (p: Piece) => {
    if (!matches.has(p)) matches.set(p, compact(p.label + p.text).includes(rest));
    return matches.get(p)!;
  };
  return links.filter((group) => {
    if (id?.index === 0 && id.key !== group.key) return false;
    if (!rest || group.number.toLowerCase().includes(rest) || compact(group.label).includes(rest))
      return true;
    return group.objects.some((o) => match(o.caption)) || group.uses.some(match);
  });
}
