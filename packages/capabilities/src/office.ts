import type { WorksheetIndex } from './worksheet-check';
import type { PageContent } from './presentation-builder';
import type { SheetContent, SheetValue } from './workbook-builder';
import type { WordBlock } from './word-builder';
import type { PictureSource } from './office-images';
import { createHash } from 'node:crypto';
import { replyTarget, type ReplyRequest } from '../../contracts/src/word-replies';
import type { DocumentFeedback } from '../../contracts/src/feedback';
import { pdfFeedback, pdfTextPage } from './pdf-feedback';
import { inspectWord } from './word-feedback';
import { planCommentEdits } from './word-comment-edits';
import type { FormatRequest } from './word-format-options';
import { wordIndex } from './word-structure';
import { feedbackPage, feedbackPreview } from './feedback';
import { documentPage, documentCursor, type DocumentBlock } from './document-page';
import { officeDesign, type OfficeDesign } from '../../contracts/src/office-design';
import { readOfficeArchive, wordWriteRestricted } from './office-archive';
import { zipSync } from 'fflate';
import { DRAWING, presentationParts, presentationText, speakerParagraph } from './presentation-xml';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { parse, elements, serialized, inlineTextNodes } from './office-xml';
import {
  spreadsheetBlocks,
  editWorkbook,
  recalculateWorkbook,
  workbookWriteRestricted,
  type CellEdit,
} from './workbook';
export type { CellEdit } from './workbook';

export { readOfficeArchive };
// One bounded parse per active tool set. The capability and the current file
// are checked on every invocation, including when the cursor advances.
interface OfficeIndex {
  type: OfficeType;
  feedback?: DocumentFeedback;
  reviewOnly?: boolean;
  layout?: ReturnType<typeof wordIndex>['layout'];
  blocks: DocumentBlock[];
}
export type ReviewCache = {
  last?: { key: string; feedback: DocumentFeedback; pages?: string[]; reviewOnly?: boolean };
  body?: { key: string; data: OfficeIndex };
  versions?: Map<string, string>;
};
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const reviewId = (hash: string) => 'comments-' + hash.slice(0, 24);
function reviewKey(hash: string, format: string, project: boolean) {
  return [format, project, hash].join('/');
}

async function pdfIndex(
  bytes: Uint8Array,
  project: boolean,
  signal?: AbortSignal,
  cache?: ReviewCache,
) {
  signal?.throwIfAborted();
  const key = cache ? reviewKey(digest(bytes), 'pdf', project) : '';
  if (cache?.last?.key === key && cache.last.pages)
    return { pages: cache.last.pages, feedback: cache.last.feedback };
  const data = await pdfFeedback(bytes, signal);
  if (cache) {
    const keepText = data.pages.reduce((n, text) => n + text.length, 0) <= 2_000_000;
    cache.last = { key, feedback: data.feedback, pages: keepText ? data.pages : undefined };
  }
  return data;
}

export async function readPdf(
  bytes: Uint8Array,
  cursor = 0,
  signal?: AbortSignal,
  cache?: ReviewCache,
  options: { project?: boolean; query?: string } = {},
) {
  documentCursor(cursor);
  return pdfTextPage(
    await pdfIndex(bytes, !!options.project, signal, cache),
    cursor,
    options.query,
  );
}

export async function readFeedback(
  bytes: Uint8Array,
  extension: string,
  cursor = 0,
  project = false,
  signal?: AbortSignal,
  cache?: ReviewCache,
  query?: string,
) {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('Invalid feedback cursor');
  const hash = cache || extension === 'docx' ? digest(bytes) : '';
  const key = reviewKey(hash, extension, project);
  const page = (data: DocumentFeedback, reviewOnly?: boolean) => ({
    ...feedbackPage(data, cursor, false, query),
    ...(extension === 'docx' &&
    !reviewOnly &&
    bytes.length <= MAX_FILE &&
    !data.partial &&
    data.entries.some(replyTarget)
      ? { reviewId: reviewId(hash) }
      : {}),
  });
  if (cache?.last?.key === key) return page(cache.last.feedback, cache.last.reviewOnly);
  if (extension === 'pdf')
    return feedbackPage(
      (await pdfIndex(bytes, project, signal, cache)).feedback,
      cursor,
      false,
      query,
    );
  if (extension !== 'docx') throw new Error('Select a DOCX or PDF for review');
  const parts = await readOfficeArchive(bytes, project);
  signal?.throwIfAborted();
  const { feedback } = inspectWord(parts, true);
  const reviewOnly = wordWriteRestricted(parts);
  if (cache) cache.last = { key, feedback, reviewOnly };
  return page(feedback, reviewOnly);
}

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MAX_FILE = 8 * 1024 * 1024;
type OfficeType = 'docx' | 'xlsx' | 'pptx';

function typeOf(parts: Map<string, Uint8Array>): OfficeType {
  if (parts.has('word/document.xml')) return 'docx';
  if (parts.has('xl/workbook.xml')) return 'xlsx';
  if (parts.has('ppt/presentation.xml')) return 'pptx';
  throw new Error('The archive does not contain a supported Office document');
}

export async function readOffice(
  bytes: Uint8Array,
  cursor = 0,
  cache?: ReviewCache,
  options: {
    project?: boolean;
    query?: string;
    signal?: AbortSignal;
    recalculate?: boolean;
    includeNotes?: boolean;
    outline?: boolean;
    layout?: boolean;
  } = {},
): Promise<Record<string, unknown>> {
  documentCursor(cursor);
  const { project = false, query, signal } = options;
  signal?.throwIfAborted();
  const hash = cache || options.layout ? digest(bytes) : '';
  const key = cache
    ? reviewKey(
        hash,
        (options.recalculate ? 'computed' : options.includeNotes ? 'office-notes' : 'office') +
          (options.layout ? '-layout' : ''),
        project,
      )
    : '';
  let data = cache?.body?.key === key ? cache.body.data : undefined;
  if (!data) {
    const index: WorksheetIndex = new Map();
    const archive = await readOfficeArchive(bytes, project, index);
    signal?.throwIfAborted();
    data = officeIndex(archive, !!options.includeNotes, index, !!options.layout);
    if (options.recalculate) {
      if (data.type !== 'xlsx') throw new Error('Recalculation requires an XLSX workbook');
      if (data.blocks.some((b) => b.formula !== undefined)) {
        const results = await recalculateWorkbook(bytes);
        signal?.throwIfAborted();
        for (const block of data.blocks) {
          if (block.formula === undefined) continue;
          const value = results.value(String(block.sheet), String(block.cell));
          if (block.value !== value) block.savedValue = block.value;
          block.value = value;
          block.calculation = 'local';
        }
      }
    }
    // Retain at most one text index, with no package bytes or media.
    if (cache) {
      if (data.feedback)
        cache.last = {
          key: reviewKey(hash, 'docx', project),
          feedback: data.feedback,
          reviewOnly: data.reviewOnly,
        };
      let size = 0;
      cache.body = data.blocks.some((b) => (size += JSON.stringify(b).length) > 2_000_000)
        ? undefined
        : { key, data };
    }
  }
  const { type, feedback, reviewOnly, blocks } = data;
  if (options.layout && type !== 'docx') throw Error('Layout inspection requires DOCX');
  if (options.outline && type !== 'docx') throw new Error('An outline requires a DOCX file');
  const subset = options.outline
    ? blocks.filter(
        (b) => b.part === 'word/document.xml' && (b.kind === 'title' || b.kind === 'heading'),
      )
    : blocks;
  return {
    type,
    ...(options.outline ? { outline: true, sourceBlocks: blocks.length } : {}),
    ...(options.layout
      ? {
          layoutId: hash.slice(0, 24),
          layout: data.layout,
        }
      : {}),
    ...(feedback
      ? { feedback: feedbackPreview(feedback, !cursor && !query && !options.outline) }
      : {}),
    ...(reviewOnly ? { reviewOnly: true } : {}),
    ...documentPage(subset, cursor, query),
  };
}

function officeIndex(
  parts: Map<string, Uint8Array>,
  includeNotes: boolean,
  index: WorksheetIndex,
  layout = false,
): OfficeIndex {
  const type = typeOf(parts);
  const blocks: Record<string, unknown>[] = [];
  if (type === 'docx')
    return {
      type,
      ...wordIndex(parts, includeNotes, layout),
      reviewOnly: wordWriteRestricted(parts),
    };
  if (includeNotes && type !== 'pptx') throw new Error('Notes require DOCX or PPTX');
  if (type === 'pptx') {
    for (const block of presentationText(parts, includeNotes)) {
      blocks.push(block);
      if (blocks.length > 10000) throw new Error('Document contains more than 10000 text blocks');
    }
  } else {
    blocks.push(...spreadsheetBlocks(parts, index));
  }
  return {
    type,
    blocks,
    reviewOnly: type === 'xlsx' && workbookWriteRestricted(parts),
  };
}

export interface TextReplacement {
  commentId?: string;
  find: string;
  replace: string;
  all?: boolean;
  part?: string;
  paragraph?: number;
  offset?: number;
}
// Literal replacement in the chat tool can span several styled runs. Reject
// ranges crossing a review boundary, a non-text object or an existing revision.
function guardReviewedRange(paragraph: XmlElement, start: number, end: number) {
  const forbidden = () => {
    throw new Error('Choose text within one review range, outside previous revisions');
  };
  let offset = 0;
  function walk(e: XmlElement, depth: number, revised: boolean) {
    if (depth > 96) forbidden();
    if (e.namespaceURI === WORD) {
      const tag = e.localName!;
      if (e !== paragraph && tag === 'p') return;
      if (['ins', 'del', 'moveFrom', 'moveTo'].includes(tag)) revised = true;
      if (
        [
          'commentRangeStart',
          'commentRangeEnd',
          'commentReference',
          'fldChar',
          'drawing',
          'tab',
          'br',
          'cr',
          'pict',
          'object',
          'del',
          'moveFrom',
        ].includes(tag) &&
        offset > start &&
        offset < end
      )
        forbidden();
      if (tag === 't') {
        const next = offset + (e.textContent ?? '').length;
        if (revised && offset < end && next > start) forbidden();
        offset = next;
        return;
      }
    }
    for (let child = e.firstChild; child; child = child.nextSibling)
      if (child.nodeType === 1) walk(child as XmlElement, depth + 1, revised);
  }
  walk(paragraph, 0, false);
}

/** Preserve all untouched package parts; replacements retain the surrounding run formatting. */
export async function editOffice(
  bytes: Uint8Array,
  input: {
    reviewId?: string;
    replacements?: TextReplacement[];
    cells?: CellEdit[];
    formatting?: FormatRequest;
    replies?: ReplyRequest;
  },
): Promise<{
  bytes: Uint8Array;
  changes: number;
  type: OfficeType;
  recalculated?: number;
  chartUpdates?: number;
  chartReview?: boolean;
}> {
  let parts = await readOfficeArchive(bytes);
  const type = typeOf(parts);
  if ([...parts.keys()].some((path) => /(^|\/)(activeX|_xmlsignatures)\//i.test(path)))
    throw new Error('Active or signed Office files can only be reviewed');
  let changes = 0,
    recalculated = 0,
    chartUpdates = 0,
    chartReview = false;
  if (type === 'docx' && wordWriteRestricted(parts))
    throw new Error('This Word document is restricted to read-only review');
  const fromComments =
    input.reviewId !== undefined || input.replacements?.some((r) => r?.commentId !== undefined);
  if (
    fromComments &&
    (type !== 'docx' ||
      bytes.length > MAX_FILE ||
      input.reviewId !== reviewId(digest(bytes)) ||
      input.replies !== undefined ||
      input.formatting !== undefined ||
      input.cells !== undefined)
  )
    throw new Error(
      'Use the current Word reviewId with only comment-targeted replacements. Read comments again.',
    );
  if (input.replies !== undefined) {
    if (
      type !== 'docx' ||
      !input.replies ||
      input.formatting !== undefined ||
      input.replacements !== undefined ||
      input.cells !== undefined
    )
      throw new Error('Use replies alone on a DOCX file');
    if (input.replies.reviewId !== reviewId(digest(bytes)))
      throw new Error('Read the current Word comments again before replying');
    const { replyToWord } = await import('./word-replies');
    parts = replyToWord(parts, input.replies.items, 'Waven');
    changes = input.replies.items.length;
  } else if (input.formatting !== undefined) {
    if (
      type !== 'docx' ||
      !input.formatting ||
      input.replacements !== undefined ||
      input.cells !== undefined
    )
      throw Error('Use formatting alone on a DOCX file');
    const { formatWord } = await import('./word-format');
    changes = formatWord(parts, bytes, input.formatting);
  } else if (type === 'docx' || type === 'pptx') {
    const review = type === 'docx' ? inspectWord(parts, true) : undefined;
    const original = review?.feedback;
    if (original?.partial) throw new Error('Could not preserve review marks');
    const items = input.replacements ?? [];
    if (items.length < 1 || items.length > 40) throw new Error('Provide 1–40 text replacements');
    const commentEdits = fromComments && review ? planCommentEdits(review, items) : undefined;
    const replacements: TextReplacement[] = commentEdits?.replacements ?? items;
    const namespace = type === 'docx' ? WORD : DRAWING;
    const notes = new Set<string>();
    const wantsNotes =
      type === 'pptx' && replacements.some((r) => r.part?.startsWith('ppt/notesSlides/'));
    const targeted = replacements.every((r) => r.part)
      ? new Set(replacements.map((r) => r.part))
      : undefined;
    const paths =
      type === 'docx'
        ? [...parts.keys()].filter((path) =>
            /^word\/(document|header\d+|footer\d+)\.xml$/.test(path),
          )
        : presentationParts(parts, wantsNotes).flatMap(({ path, notes: part }) => {
            if (!part || !replacements.some((r) => r.part === part)) return [path];
            notes.add(part);
            return [path, part];
          });
    const documents = paths
      .filter((path) => !targeted || targeted.has(path))
      .map((path) => ({ path, document: parse(parts.get(path)!) }));
    const changed = new Set<string>();
    let replacedCharacters = 0;
    for (const replacement of replacements) {
      if (
        replacement.offset !== undefined &&
        (replacement.all ||
          !replacement.part ||
          replacement.paragraph === undefined ||
          !Number.isSafeInteger(replacement.offset) ||
          replacement.offset < 0)
      )
        throw new Error('Use offset with a single part and paragraph');
      if (!replacement.find || replacement.find.length > 2000 || replacement.replace.length > 10000)
        throw new Error('Invalid replacement text length');
      let found = 0;
      for (const { document, path } of documents) {
        if (replacement.part && replacement.part !== path) continue;
        if (
          type === 'pptx' &&
          !replacement.part &&
          /^(?:0|false|off)$/i.test(document.documentElement?.getAttribute('show') ?? '')
        )
          continue;
        // Global slide edits must never change speaker notes.
        if (notes.has(path)) {
          if (replacement.part !== path) continue;
          if (replacement.paragraph === undefined || replacement.all)
            throw new Error('Use a specific part and paragraph for speaker notes');
        }
        for (const [paragraphIndex, paragraph] of elements(document, namespace, 'p').entries()) {
          if (replacement.paragraph !== undefined && replacement.paragraph !== paragraphIndex)
            continue;
          if (notes.has(path) && !speakerParagraph(paragraph)) continue;
          // The same heading occurs in the generated TOC and in the body.
          // Editing a cache does not change the chapter and a field refresh
          // would overwrite the edit. Unqualified replacements target prose.
          if (review?.stories.get(path)?.[paragraphIndex]?.contents) {
            if (replacement.paragraph !== undefined && replacement.part === path)
              throw new Error(
                'This is a generated contents entry. Edit the linked heading and refresh the table of contents.',
              );
            continue;
          }
          const nodes = inlineTextNodes(paragraph, namespace);
          const text = nodes.map((node) => node.textContent ?? '').join('');
          const matches: number[] = [];
          const { find, offset } = replacement;
          let position =
            offset === undefined ? text.indexOf(find) : text.startsWith(find, offset) ? offset : -1;
          while (position >= 0) {
            if (!replacement.all && (found || matches.length))
              throw new Error(
                'More than one match. Use part, paragraph, a longer unique phrase or offset. Use all only for an intentional global edit.',
              );
            matches.push(position);
            replacedCharacters += replacement.replace.length;
            if (changes + found + matches.length > 5000 || replacedCharacters > 2_000_000)
              throw new Error('Too many changes for one copy. Narrow the replacement range.');
            if (offset !== undefined) break;
            position = text.indexOf(find, position + (replacement.all ? find.length : 1));
          }
          if (
            matches.length &&
            type === 'pptx' &&
            (elements(paragraph, DRAWING, 'fld').length ||
              elements(paragraph, DRAWING, 'br').length)
          )
            throw new Error('Choose text in one slide paragraph without fields or line breaks');
          if (matches.length) changed.add(path);
          for (const start of matches.reverse()) {
            const end = start + replacement.find.length;
            if (type === 'docx') guardReviewedRange(paragraph, start, end);
            let offset = 0,
              first = true;
            for (const node of nodes) {
              const content = node.textContent ?? '';
              const nodeEnd = offset + content.length;
              if (nodeEnd > start && offset < end) {
                const before = content.slice(0, Math.max(0, start - offset));
                const after = content.slice(Math.max(0, end - offset));
                node.textContent = before + (first ? replacement.replace : '') + after;
                node.setAttributeNS(
                  'http://www.w3.org/XML/1998/namespace',
                  'xml:space',
                  'preserve',
                );
                first = false;
              }
              offset = nodeEnd;
            }
            found++;
          }
        }
      }
      if (!found) throw new Error(`Text was not found: ${replacement.find.slice(0, 80)}`);
      changes += found;
    }
    for (const { path, document } of documents) {
      if (changed.has(path)) parts.set(path, serialized(document));
    }
    if (original?.entries.length) {
      const checked = inspectWord(parts, true);
      commentEdits?.verify(checked);
      const next = checked.feedback;
      const reopened = new Map(next.entries.map((e) => [e.id, e]));
      if (
        next.partial ||
        original.entries.some((e) => {
          const after = reopened.get(e.id);
          return (
            e.kind === 'comment' &&
            (!after ||
              (!!e.quote && !after.quote) ||
              e.parentId !== after.parentId ||
              e.resolved !== after.resolved ||
              e.body !== after.body)
          );
        })
      )
        throw new Error('Could not preserve review marks');
    }
  } else {
    const result = await editWorkbook(parts, input.cells ?? []);
    changes = result.changes;
    recalculated = result.recalculated;
    chartUpdates = result.chartUpdates;
    chartReview = result.chartReview;
  }
  const output = zipSync(Object.fromEntries(parts), { level: 6 });
  if (output.length > MAX_FILE) throw new Error('The output exceeds the 8 MiB file limit');
  return {
    bytes: output,
    changes,
    type,
    ...(recalculated ? { recalculated } : {}),
    ...(chartUpdates ? { chartUpdates } : {}),
    ...(chartReview ? { chartReview } : {}),
  };
}

export async function createOffice(
  input: {
    format: OfficeType;
    title: string;
    design?: OfficeDesign;
    paragraphs?: string[];
    blocks?: WordBlock[];
    rows?: SheetValue[][];
    sheets?: SheetContent[];
    sheetName?: string;
    slides?: PageContent[];
  },
  readPicture?: PictureSource,
): Promise<Uint8Array> {
  const design = officeDesign(input.design);
  if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 300)
    throw new Error('Provide a title of 1–300 characters');
  if (input.sheets !== undefined && input.format !== 'xlsx')
    throw new Error('Worksheets require XLSX');
  if (input.blocks !== undefined && (input.format !== 'docx' || input.paragraphs !== undefined))
    throw new Error('Choose either blocks or paragraphs for a Word document');
  if (input.format === 'docx') {
    const { createWord } = await import('./word-builder');
    if (input.blocks !== undefined && !Array.isArray(input.blocks))
      throw new Error('Invalid Word blocks');
    return createWord(
      input.title,
      input.blocks ?? { paragraphs: input.paragraphs ?? [] },
      readPicture,
      design,
    );
  }
  if (input.format === 'xlsx') {
    const { createSpreadsheet } = await import('./workbook-builder');
    const output = await createSpreadsheet(input, design);
    if (output.length > MAX_FILE) throw new Error('The output exceeds the 8 MiB file limit');
    return output;
  }
  if (input.format === 'pptx') {
    const { createPresentation } = await import('./presentation-builder');
    return createPresentation(input.title, input.slides ?? [], readPicture, design);
  }
  throw new Error('Supported formats are docx, xlsx and pptx');
}
