import type { Document, Element } from '@xmldom/xmldom';
import { possibleFieldError } from '../../contracts/src/office';
import { isRevision } from '../../contracts/src/feedback';
import { inspectWord, parseWordXml } from './word-feedback';

const key = (s: string) => s.trim().normalize('NFC').toLowerCase();
const attr = (e: Element, n: string) => e.getAttributeNS(e.namespaceURI, n) ?? '';
const enabled = (e: Element) => !/^(false|0|off)$/i.test(attr(e, 'val'));
const children = (e: Element, n: string) => Array.from(e.getElementsByTagNameNS(e.namespaceURI, n));
const elements = (doc: Document, n: string) => Array.from(doc.getElementsByTagNameNS('*', n));
const needsName = /^\s*(?:REF|PAGEREF|NOTEREF)\s+(?:"([^"]+)"|([^\s\\]+))/i;
type Location = { part: string; paragraph: number };

// Read cached instructions and file properties only. No field evaluation,
// external targets, author names, bookmark names or comment bodies in summary.
export function inspectSubmission(parts: Map<string, Uint8Array>) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let partial = false;
  const xml = (name: string) => {
    const bytes = parts.get(name);
    if (!bytes) return;
    if (bytes.length > 4 * 1024 * 1024) {
      partial = true;
      return;
    }
    try {
      return parseWordXml(decoder.decode(bytes));
    } catch {
      partial = true;
      return;
    }
  };
  const has = (doc: Document | undefined, ...tags: string[]) =>
    !!doc && tags.some((name) => elements(doc, name).some((e) => e.textContent?.trim()));
  const core = xml('docProps/core.xml'),
    app = xml('docProps/app.xml'),
    settings = xml('word/settings.xml');
  const metadata = {
    creator: has(core, 'creator'),
    lastEditor: has(core, 'lastModifiedBy'),
    organization: has(app, 'Manager', 'Company'),
    reviewAuthors: false,
    people: parts.has('word/people.xml'),
  };
  const trackChanges = !!settings && elements(settings, 'trackRevisions').some(enabled);
  const styles = new Set<string>(),
    fonts = new Map<string, string>(),
    embedded = new Set<string>();
  function registerFonts(node: Element) {
    for (const k of ['ascii', 'hAnsi', 'eastAsia', 'cs']) {
      const name = attr(node, k).trim();
      if (!name || name.startsWith('+')) continue;
      if (name.length > 100 || fonts.size >= 64) {
        partial = true;
        continue;
      }
      fonts.set(key(name), name);
    }
  }
  const bookmarks = new Set<string>();
  const references: (Location & { name: string })[] = [];
  const fields = { contents: 0, references: 0, sequences: 0, pages: 0 };
  const broken: Location[] = [];
  let brokenCount = 0;
  function field(instr: string, at: Location) {
    const op = instr.trim().split(/\s+/, 1)[0].toUpperCase();
    if (op === 'TOC') fields.contents++;
    else if (op === 'SEQ') fields.sequences++;
    else if (/^(PAGE|NUMPAGES|SECTIONPAGES)$/.test(op)) fields.pages++;
    else if (/^(REF|PAGEREF|NOTEREF)$/.test(op)) {
      fields.references++;
      const target = needsName.exec(instr);
      if (target && references.length < 10000)
        references.push({ ...at, name: key(target[1] || target[2]) });
      else partial = true;
    }
  }
  const { feedback } = inspectWord(parts, false, (part, paragraphs, lines) => {
    // A complex field can span runs and paragraphs. Only its instruction
    // before the separator matters. Ignore text left by deleted revisions.
    const stack: ({ text: string; at: Location } | undefined)[] = [];
    function finish() {
      const current = stack[stack.length - 1];
      if (current) {
        field(current.text, current.at);
        stack[stack.length - 1] = undefined;
      }
    }
    for (const [index, p] of paragraphs.entries()) {
      const at = { part, paragraph: index + 1 };
      const text = lines[index].text;
      if (possibleFieldError(text)) {
        brokenCount++;
        if (broken.length < 24) broken.push(at);
      }
      // Nested text boxes appear as separate paragraphs in the story.
      const visit = (node: Element, depth: number) => {
        if (depth > 80) {
          partial = true;
          return;
        }
        for (let item = node.firstChild; item; item = item.nextSibling) {
          if (item.nodeType !== 1) continue;
          const n = item as Element;
          if (n.namespaceURI === p.namespaceURI) {
            switch (n.localName) {
              case 'p':
              case 'del':
              case 'moveFrom':
              case 'rPrChange':
              case 'pPrChange':
                continue;
              case 'rFonts':
                registerFonts(n);
                continue;
              case 'pStyle':
              case 'rStyle':
                styles.add(attr(n, 'val'));
                continue;
              case 'bookmarkStart':
                bookmarks.add(key(attr(n, 'name')));
                continue;
              case 'fldSimple':
                field(attr(n, 'instr'), at);
                break;
              case 'fldChar': {
                const type = attr(n, 'fldCharType');
                if (type === 'begin') stack.push({ text: '', at });
                else if (type === 'separate') finish();
                else if (type === 'end') {
                  finish();
                  stack.pop();
                }
                continue;
              }
              case 'instrText': {
                const current = stack.at(-1);
                if (current && current.text.length < 512)
                  current.text += (n.textContent ?? '').slice(0, 512);
                continue;
              }
            }
          }
          if (n.firstChild) visit(n, depth + 1);
        }
      };
      visit(p, 0);
    }
    if (stack.length) partial = true;
  });
  const entries = feedback.entries;
  metadata.reviewAuthors = entries.some((e) => !!e.author?.trim());
  const comments = entries.filter((e) => e.kind === 'comment');
  const review = {
    comments: comments.length,
    replies: comments.filter((e) => e.parentId).length,
    resolved: comments.filter((e) => e.resolved && !e.parentId).length,
    revisions: entries.filter((e) => isRevision(e.kind)).length,
    trackChanges,
  };
  const missing = references.filter((r) => !bookmarks.has(r.name));
  const styleDoc = xml('word/styles.xml');
  if (styleDoc) {
    for (const defaults of elements(styleDoc, 'docDefaults'))
      children(defaults, 'rFonts').forEach(registerFonts);
    const byId = new Map<string, Element>();
    for (const style of elements(styleDoc, 'style')) {
      const id = attr(style, 'styleId');
      byId.set(id, style);
      if (/^(1|true|on)$/i.test(attr(style, 'default'))) styles.add(id);
    }
    // Set iteration adds inherited styles once, even for a cyclic basedOn.
    for (const id of styles) {
      const node = byId.get(id);
      if (!node) continue;
      children(node, 'rFonts').forEach(registerFonts);
      const parent = children(node, 'basedOn')[0];
      if (parent) styles.add(attr(parent, 'val'));
    }
  }
  const table = xml('word/fontTable.xml');
  if (table)
    for (const font of elements(table, 'font')) {
      if (children(font, 'embedRegular').length) embedded.add(key(attr(font, 'name')));
    }
  const positions = [...broken, ...missing]
    .slice(0, 24)
    .map(({ part, paragraph }) => ({ part, paragraph }));
  const summary = {
    metadata,
    review,
    fields,
    fieldChecks: { missingBookmarks: missing.length, errorText: brokenCount, positions },
    partial: partial || !!feedback.partial,
    explicitFontFamilies: fonts.size,
  };
  return {
    summary,
    fonts: [...fonts].filter(([name]) => !embedded.has(name)).map(([, value]) => value),
  };
}

export type SubmissionSummary = ReturnType<typeof inspectSubmission>['summary'];
