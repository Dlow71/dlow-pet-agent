import type { WorksheetIndex } from './worksheet-check';
import type { PageContent } from './presentation-builder';
import type { WordBlock } from './word-builder';
import type { PictureSource } from './office-images';
import { createHash } from 'node:crypto';
import type { DocumentFeedback } from '../../contracts/src/feedback';
import { pdfFeedback, pdfTextPage } from './pdf-feedback';
import { inspectWord } from './word-feedback';
import type { FormatRequest } from './word-format-options';
import { wordIndex } from './word-structure';
import { feedbackPage, feedbackPreview } from './feedback';
import { documentPage, documentCursor, type DocumentBlock } from './document-page';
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
  last?: { key: string; feedback: DocumentFeedback; pages?: string[] };
  body?: { key: string; data: OfficeIndex };
  versions?: Map<string, string>;
};
function reviewKey(bytes: Uint8Array, format: string, project: boolean) {
  return [format, project, createHash('sha256').update(bytes).digest('hex')].join('/');
}

async function pdfIndex(
  bytes: Uint8Array,
  project: boolean,
  signal?: AbortSignal,
  cache?: ReviewCache,
) {
  signal?.throwIfAborted();
  const key = cache ? reviewKey(bytes, 'pdf', project) : '';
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
  const key = cache ? reviewKey(bytes, extension, project) : '';
  if (cache?.last?.key === key) return feedbackPage(cache.last.feedback, cursor, false, query);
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
  if (cache) cache.last = { key, feedback };
  return feedbackPage(feedback, cursor, false, query);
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
  const key = cache
    ? reviewKey(
        bytes,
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
        cache.last = { key: reviewKey(bytes, 'docx', project), feedback: data.feedback };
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
          layoutId: createHash('sha256').update(bytes).digest('hex').slice(0, 24),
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
  input: { replacements?: TextReplacement[]; cells?: CellEdit[]; formatting?: FormatRequest },
): Promise<{
  bytes: Uint8Array;
  changes: number;
  type: OfficeType;
  recalculated?: number;
  chartUpdates?: number;
  chartReview?: boolean;
}> {
  const parts = await readOfficeArchive(bytes);
  const type = typeOf(parts);
  if ([...parts.keys()].some((path) => /(^|\/)(activeX|_xmlsignatures)\//i.test(path)))
    throw new Error('Active or signed Office files can only be reviewed');
  let changes = 0,
    recalculated = 0,
    chartUpdates = 0,
    chartReview = false;
  if (type === 'docx' && wordWriteRestricted(parts))
    throw new Error('This Word document is restricted to read-only review');
  if (input.formatting !== undefined) {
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
    const original = type === 'docx' ? inspectWord(parts, true).feedback : undefined;
    if (original?.partial) throw new Error('Could not preserve review marks');
    const replacements = input.replacements ?? [];
    if (replacements.length < 1 || replacements.length > 40)
      throw new Error('Provide 1–40 text replacements');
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
      const next = inspectWord(parts, true).feedback;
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
    paragraphs?: string[];
    blocks?: WordBlock[];
    rows?: (string | number | boolean)[][];
    sheetName?: string;
    slides?: PageContent[];
  },
  readPicture?: PictureSource,
): Promise<Uint8Array> {
  if (!input.title || input.title.length > 300)
    throw new Error('Provide a title of 1–300 characters');
  if (input.blocks !== undefined && (input.format !== 'docx' || input.paragraphs !== undefined))
    throw new Error('Choose either blocks or paragraphs for a Word document');
  if (input.format === 'docx') {
    if (input.blocks) {
      const { createWord } = await import('./word-builder');
      return createWord(input.title, input.blocks, readPicture);
    }
    const paragraphs = input.paragraphs ?? [];
    if (paragraphs.length > 200 || paragraphs.some((text) => text.length > 10000))
      throw new Error('Use at most 200 paragraphs, 10000 characters each');
    const { Document, Paragraph, Packer, HeadingLevel } = await import('docx');
    return Packer.toBuffer(
      new Document({
        sections: [
          {
            children: [
              new Paragraph({ text: input.title, heading: HeadingLevel.TITLE }),
              ...paragraphs.map((text) => new Paragraph({ text, spacing: { after: 160 } })),
            ],
          },
        ],
      }),
    );
  }
  if (input.format === 'xlsx') {
    const rows = input.rows ?? [];
    if (
      rows.length > 1000 ||
      rows.some((row) => row.length > 100) ||
      rows.reduce((n, row) => n + row.length, 0) > 10000
    )
      throw new Error('Use at most 10000 cells, 1000 rows and 100 columns');
    if (
      rows.some((row) =>
        row.some((value) =>
          typeof value === 'string'
            ? value.length > 10000
            : typeof value === 'number'
              ? !Number.isFinite(value)
              : typeof value !== 'boolean',
        ),
      )
    )
      throw new Error('Unsupported cell value');
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'DLOWAPI';
    const sheet = workbook.addWorksheet(input.sheetName || 'Sheet1');
    sheet.addRows(rows);
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.getRow(1).font = { bold: true, color: { argb: 'FF33422C' } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEDD' } };
    sheet.columns.forEach((column) => {
      column.width = 22;
    });
    return new Uint8Array(await workbook.xlsx.writeBuffer());
  }
  if (input.format === 'pptx') {
    const { createPresentation } = await import('./presentation-builder');
    return createPresentation(input.title, input.slides ?? [], readPicture);
  }
  throw new Error('Supported formats are docx, xlsx and pptx');
}
