import { XMLSerializer, type Document, type Element } from '@xmldom/xmldom';
import {
  replyCount,
  replyTarget,
  replyText,
  type WordReply,
} from '../../contracts/src/word-replies';
import { wordWriteRestricted } from './word-protection';
import { inspectWord, parseWordXml } from './word-feedback';

const xml = 'http://www.w3.org/XML/1998/namespace';
const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const w14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const w15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const cid = 'http://schemas.microsoft.com/office/word/2016/wordml/cid';
const cex = 'http://schemas.microsoft.com/office/word/2018/wordml/cex';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
const body = 'word/document.xml';
const relationships = 'word/_rels/document.xml.rels';
const contentTypes = '[Content_Types].xml';
const decoder = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();
const unsupported = () =>
  new Error('Could not safely attach this reply. Keep it in a separate response document.');
const all = (node: Element | Document, ns: string, name: string) =>
  Array.from(node.getElementsByTagNameNS(ns, name));
const attribute = (node: Element, ns: string, name: string) => node.getAttributeNS(ns, name) ?? '';
const root = (doc: Document) => doc.documentElement!;
type Archive = Map<string, Uint8Array>;

function part(parts: Archive, name: string, ns: string, local: string) {
  const source = parts.get(name);
  if (!source) throw unsupported();
  const doc = parseWordXml(decoder.decode(source));
  if (root(doc)?.namespaceURI !== ns || root(doc).localName !== local) throw unsupported();
  return doc;
}
function child(parent: Element, ns: string, name: string, values: Record<string, string> = {}) {
  const node = parent.ownerDocument!.createElementNS(ns, name);
  for (const [attr, value] of Object.entries(values)) {
    if (attr.includes(':')) node.setAttributeNS(ns, attr, value);
    else node.setAttribute(attr, value);
  }
  parent.appendChild(node);
  return node;
}
function bytes(doc: Document) {
  return encoder.encode(new XMLSerializer().serializeToString(doc));
}

// Comment metadata has its own relationship and content type for each Word
// generation. Do not infer a relationship from an orphaned ZIP entry.
function commentData(parts: Archive) {
  const rels = part(parts, relationships, rel, 'Relationships');
  const overrides = part(parts, contentTypes, types, 'Types');
  const refs = all(rels, rel, 'Relationship'),
    kinds = all(overrides, types, 'Override');
  function open(name: string, uri: string, ns: string, tag: string) {
    const path = 'word/' + name + '.xml';
    const links = refs.filter((e) => e.getAttribute('Type')?.endsWith('/' + name));
    const declarations = kinds.filter((e) => e.getAttribute('PartName') === '/' + path);
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.' + name + '+xml';
    if (!parts.has(path) && !links.length && !declarations.length) return;
    if (
      links.length !== 1 ||
      links[0].getAttribute('Type') !== uri + '/' + name ||
      ![name + '.xml', '/' + path].includes(links[0].getAttribute('Target') ?? '') ||
      (links[0].getAttribute('TargetMode') || 'Internal') !== 'Internal' ||
      declarations.length !== 1 ||
      declarations[0].getAttribute('ContentType') !== mime
    )
      throw unsupported();
    return part(parts, path, ns, tag);
  }
  const comments = open(
    'comments',
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    w,
    'comments',
  );
  if (!comments) throw unsupported();
  const extUri = 'http://schemas.microsoft.com/office/2011/relationships';
  let extended = open('commentsExtended', extUri, w15, 'commentsEx');
  const ids = open(
    'commentsIds',
    'http://schemas.microsoft.com/office/2016/09/relationships',
    cid,
    'commentsIds',
  );
  const metadata = open(
    'commentsExtensible',
    'http://schemas.microsoft.com/office/2018/08/relationships',
    cex,
    'commentsExtensible',
  );
  if (metadata && !ids) throw unsupported();
  const changes: Archive = new Map();
  // A legacy range may have only comments.xml. Supply the threading part
  // once, without converting any original note into a reply.
  if (!extended) {
    if (ids) throw unsupported();
    extended = parseWordXml('<w15:commentsEx xmlns:w15="' + w15 + '"/>');
    const reserved = new Set(refs.map((e) => e.getAttribute('Id')));
    let n = 1;
    while (reserved.has('rId' + n)) n++;
    child(root(rels), rel, 'Relationship', {
      Id: 'rId' + n,
      Type: extUri + '/commentsExtended',
      Target: 'commentsExtended.xml',
    });
    child(root(overrides), types, 'Override', {
      PartName: '/word/commentsExtended.xml',
      ContentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml',
    });
    changes.set(relationships, bytes(rels));
    changes.set(contentTypes, bytes(overrides));
  }
  return { changes, comments, extended, ids, metadata };
}

// Keep every source byte outside the new reference runs. The thread parent
// alone isn't sufficient for Word to display a reply in the page margin.
function addReferences(source: Uint8Array, attach: Map<string, number>) {
  const text = decoder.decode(source),
    doc = parseWordXml(text);
  const offsets = [0];
  for (const e of text.matchAll(/\r\n?|\n/g)) offsets.push(e.index! + e[0].length);
  const inserts: { offset: number; value: string }[] = [];
  for (const point of all(doc, w, 'commentReference')) {
    const id = attribute(point, w, 'id');
    const next = attach.get(id);
    if (next === undefined) continue;
    const run = point.parentNode as Element,
      p = run.parentNode as Element;
    if (
      run.namespaceURI !== w ||
      run.localName !== 'r' ||
      p.namespaceURI !== w ||
      p.localName !== 'p' ||
      !run.lineNumber ||
      !run.columnNumber ||
      Array.from(run.childNodes).some(
        (e) =>
          e !== point &&
          (e.nodeType === 1 ? (e as Element).localName !== 'rPr' : !!e.textContent?.trim()),
      )
    )
      throw unsupported();
    const start = offsets[run.lineNumber - 1] + run.columnNumber - 1;
    const close = '</' + run.tagName + '>',
      end = text.indexOf(close, start);
    if (
      !Number.isSafeInteger(start) ||
      end < start ||
      !text.startsWith('<' + run.tagName, start) ||
      /<\?|<!/.test(text.slice(start, end))
    )
      throw unsupported();
    inserts.push({
      offset: end + close.length,
      value:
        '<w:r xmlns:w="' +
        w +
        '"><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="' +
        next +
        '"/></w:r>',
    });
  }
  if (inserts.length !== attach.size) throw unsupported();
  let last = 0;
  const pieces: string[] = [];
  for (const { offset, value } of inserts) {
    if (offset <= last) throw unsupported();
    pieces.push(text.slice(last, offset), value);
    last = offset;
  }
  pieces.push(text.slice(last));
  return encoder.encode(pieces.join(''));
}

function addComment(
  parent: Element,
  id: number,
  author: string,
  text: string,
  para: string,
  date: string,
) {
  const note = child(parent, w, 'w:comment', {
    'w:id': String(id),
    'w:author': author,
    'w:date': date,
  });
  const p = child(note, w, 'w:p');
  p.setAttributeNS(w14, 'w14:paraId', para);
  const marker = child(p, w, 'w:r');
  child(marker, w, 'w:annotationRef');
  const run = child(p, w, 'w:r');
  text.split('\n').forEach((value, i) => {
    if (i) child(run, w, 'w:br');
    const t = child(run, w, 'w:t');
    t.setAttributeNS(xml, 'xml:space', 'preserve');
    t.appendChild(t.ownerDocument!.createTextNode(value));
  });
}

function reserveIds(docs: Document[]) {
  const taken = new Set<string>();
  for (const doc of docs)
    for (const e of all(doc, '*', '*')) {
      for (const a of Array.from(e.attributes)) {
        if (a.localName === 'paraId' || a.localName === 'durableId')
          taken.add(a.value.toUpperCase());
      }
    }
  return () => {
    for (let i = 0; i < 32; i++) {
      const n = crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff;
      if (!n || n === 0x7fffffff) continue;
      const id = n.toString(16).toUpperCase().padStart(8, '0');
      if (!taken.has(id)) {
        taken.add(id);
        return id;
      }
    }
    throw unsupported();
  };
}

function readParents(comments: Document) {
  const parents = new Map<string, Element>();
  const known = new Set<string>();
  let max = -1;
  for (const note of all(comments, w, 'comment')) {
    const id = attribute(note, w, 'id');
    const ps = all(note, w, 'p');
    if (
      !/^(?:0|[1-9]\d{0,9})$/.test(id) ||
      parents.has(id) ||
      note.parentNode !== root(comments) ||
      !ps.length
    )
      throw unsupported();
    max = Math.max(max, Number(id));
    for (const p of ps) {
      const hex = attribute(p, w14, 'paraId').toUpperCase();
      if (hex && (!/^[A-F0-9]{8}$/.test(hex) || known.has(hex))) throw unsupported();
      if (hex) known.add(hex);
    }
    parents.set(id, ps.at(-1)!);
  }
  return { parents, max };
}

/** Shared by the renderer worker and Pi. Return a new map only after
 * re-reading every original mark, every new reply and its reference. */
export function replyToWord(parts: Archive, items: WordReply[], name: string) {
  const author = replyText(name, true);
  if (
    !author ||
    !Array.isArray(items) ||
    !items.length ||
    items.length > replyCount ||
    new Set(items.map((item) => item?.commentId)).size !== items.length ||
    items.some((item) => !replyText(item?.text))
  )
    throw new Error('Check the name, reply text and comment selection.');
  if (
    !parts.has(body) ||
    [...parts.keys()].some((k) => /(^|\/)(?:_xmlsignatures|activeX)\/|vbaProject\.bin$/i.test(k)) ||
    wordWriteRestricted(parts)
  )
    throw unsupported();
  const before = inspectWord(parts, true);
  if (before.feedback.partial || before.feedback.entries.length + items.length > 2000)
    throw unsupported();
  const { changes, comments, extended, ids, metadata } = commentData(parts);
  const { parents, max } = readParents(comments);
  const unique = reserveIds([
    comments,
    extended,
    ...(ids ? [ids] : []),
    ...(metadata ? [metadata] : []),
  ]);
  if (max + items.length > 0x7fffffff) throw unsupported();
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const link = new Map<string, number>();
  const expected = new Map<string, { parentId: string; body: string }>();
  const lookup = new Map(before.feedback.entries.map((e) => [e.id, e]));
  const records = all(extended, w15, 'commentEx');
  let next = max;
  for (const item of items) {
    const e = lookup.get(item.commentId);
    if (!e || !replyTarget(e)) throw unsupported();
    const id = e.id.slice(2);
    const para = parents.get(id);
    const point = before.markers.get(id)?.point;
    if (!para || !point || point.part !== body) throw unsupported();
    let parent = attribute(para, w14, 'paraId');
    if (!parent) {
      if (ids) throw unsupported();
      parent = unique();
      para.setAttributeNS(w14, 'w14:paraId', parent);
    }
    const recordsForParent = records.filter(
      (row) => attribute(row, w15, 'paraId').toUpperCase() === parent.toUpperCase(),
    );
    if (
      recordsForParent.length > 1 ||
      recordsForParent.some((row) => attribute(row, w15, 'paraIdParent'))
    )
      throw unsupported();
    if (!recordsForParent.length)
      child(root(extended), w15, 'w15:commentEx', { 'w15:paraId': parent });
    const children = before.feedback.entries.filter((row) => row.parentId === e.id);
    const text = replyText(item.text);
    if (children.some((row) => row.author === author && row.body === text))
      throw new Error('This reply is already in the thread.');
    let target = id;
    for (const row of children) {
      const ref = before.markers.get(row.id.slice(2))?.point;
      if (
        ref &&
        ref.part === point.part &&
        ref.paragraph === point.paragraph &&
        ref.offset === point.offset
      )
        target = row.id.slice(2);
    }
    const paragraph = unique(),
      n = ++next;
    link.set(target, n);
    expected.set('c-' + n, { parentId: e.id, body: text });
    addComment(root(comments), n, author, text, paragraph, now);
    child(root(extended), w15, 'w15:commentEx', {
      'w15:paraId': paragraph,
      'w15:paraIdParent': parent,
      'w15:done': '0',
    });
    if (ids) {
      const key = unique();
      child(root(ids), cid, 'w16cid:commentId', {
        'w16cid:paraId': paragraph,
        'w16cid:durableId': key,
      });
      if (metadata)
        child(root(metadata), cex, 'w16cex:commentExtensible', {
          'w16cex:durableId': key,
          'w16cex:dateUtc': now,
        });
    }
  }
  if (link.size !== items.length) throw unsupported();
  changes.set(body, addReferences(parts.get(body)!, link));
  changes.set('word/comments.xml', bytes(comments));
  changes.set('word/commentsExtended.xml', bytes(extended));
  if (ids) changes.set('word/commentsIds.xml', bytes(ids));
  if (metadata) changes.set('word/commentsExtensible.xml', bytes(metadata));
  const out = new Map([...parts, ...changes]);
  const after = inspectWord(out, true);
  const checked = new Map(after.feedback.entries.map((e) => [e.id, e]));
  if (after.feedback.partial || checked.size !== lookup.size + items.length) throw unsupported();
  for (const [id, old] of lookup)
    if (JSON.stringify(checked.get(id)) !== JSON.stringify(old)) throw unsupported();
  for (const [id, want] of expected) {
    const record = checked.get(id);
    const marker = after.markers.get(id.slice(2));
    const target = before.markers.get(want.parentId.slice(2));
    if (
      record?.kind !== 'comment' ||
      record.parentId !== want.parentId ||
      record.body !== want.body ||
      record.author !== author ||
      record.date !== now ||
      record.resolved ||
      !marker?.point ||
      JSON.stringify(marker.point) !== JSON.stringify(target?.point)
    )
      throw unsupported();
  }
  return out;
}
