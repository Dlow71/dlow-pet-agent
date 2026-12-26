import { documentPage, documentLines } from './document-page';
import type { PDFDocumentProxy } from 'unpdf/pdfjs';
import type { FeedbackKind, PageRegion } from '../../contracts/src/feedback';
import { FeedbackIndex, cleanText, feedbackPreview } from './feedback';

const types = new Map<string, FeedbackKind>([
  ['Text', 'comment'],
  ['FreeText', 'freeText'],
  ['Highlight', 'highlight'],
  ['Underline', 'underline'],
  ['StrikeOut', 'strikeOut'],
  ['Squiggly', 'squiggly'],
  ['Ink', 'ink'],
  ['Stamp', 'stamp'],
  ['Caret', 'caret'],
  ...['Square', 'Circle', 'Line', 'Polygon', 'PolyLine'].map((s) => [s, 'shape'] as const),
]);

type Page = Awaited<ReturnType<PDFDocumentProxy['getPage']>>;
type Viewport = ReturnType<Page['getViewport']>;
type Annotation = {
  id: string;
  subtype: string;
  annotationFlags?: number;
  titleObj?: { str?: string };
  contentsObj?: { str?: string };
  richText?: { str?: string };
  textContent?: string[];
  overlaidText?: string;
  modificationDate?: string;
  creationDate?: string;
  inReplyTo?: string;
  replyType?: string;
  rect?: number[];
  state?: string;
  stateModel?: string;
};

function region(page: number, viewport: Viewport, rect?: number[]): PageRegion {
  if (rect?.length !== 4 || !rect.every(Number.isFinite)) return { page };
  const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1]);
  const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3]);
  const unit = (v: number) => Math.max(0, Math.min(1, v));
  const left = unit(Math.min(x1, x2) / viewport.width);
  const top = unit(Math.min(y1, y2) / viewport.height);
  const width = unit(Math.max(x1, x2) / viewport.width) - left;
  const height = unit(Math.max(y1, y2) / viewport.height) - top;
  return width > 0 && height > 0 ? { page, bounds: [left, top, width, height] } : { page };
}

type TextItems = Awaited<ReturnType<Page['getTextContent']>>['items'];

// A sticky note frequently has only an icon and no text range. A nearby
// line helps orient the reader, but it must never become a replacement target.
function nearbyLine(items: TextItems, rect?: number[]) {
  if (!rect || rect.length !== 4 || items.length > 12000) return;
  const x = (rect[0] + rect[2]) / 2,
    y = (rect[1] + rect[3]) / 2;
  let best = Infinity,
    nearest = -1;
  for (const [i, item] of items.entries()) {
    if (!('str' in item) || !item.str.trim() || !item.height) continue;
    const [a, b, c, d, left, bottom] = item.transform;
    if (b || c || a <= 0 || d <= 0) continue;
    const dy = Math.abs(bottom + item.height * 0.36 - y);
    const dx = Math.max(0, left - x, x - left - item.width);
    if (dx > 160 || dy > Math.max(14, item.height * 1.5)) continue;
    const score = dy + dx * 0.12;
    if (score < best) {
      best = score;
      nearest = i;
    }
  }
  const center = items[nearest];
  if (!center || !('str' in center)) return;
  const line: string[] = [];
  for (let i = Math.max(0, nearest - 80); i < Math.min(items.length, nearest + 81); i++) {
    const item = items[i];
    if (!('str' in item) || Math.abs(item.transform[5] - center.transform[5]) > center.height * 0.4)
      continue;
    line.push(item.str);
  }
  return line.join('').trim().slice(0, 440);
}

function readAnnotations(
  index: FeedbackIndex,
  page: Page,
  annotations: Annotation[],
  items: TextItems,
) {
  const viewport = page.getViewport({ scale: 1 });
  const hidden = new Set<string>();
  const children = new Map<string, string[]>();
  for (const mark of annotations) {
    const parent = mark.inReplyTo && mark.replyType === 'R' ? mark.inReplyTo : undefined;
    const flags = mark.annotationFlags ?? 0;
    if (flags & 3 || (!parent && flags & 32)) hidden.add(mark.id);
    if (parent) {
      const replies = children.get(parent) ?? [];
      replies.push(mark.id);
      children.set(parent, replies);
    }
  }
  // Hide the entire descendant chain, even if replies precede their root.
  for (const id of hidden) for (const child of children.get(id) ?? []) hidden.add(child);
  for (const a of annotations) {
    const kind = types.get(a.subtype);
    // Popups duplicate their parent. Actions, links, file attachments, form fields
    // and signatures are not review instructions and never cross this boundary.
    if (!kind || a.replyType === 'Group') continue;
    const parentId = a.inReplyTo && a.replyType === 'R' ? a.inReplyTo : undefined;
    // NoView commonly marks a real reply with no separate icon. Hidden and
    // invisible annotations (including their replies) must stay private.
    if (hidden.has(a.id)) {
      index.data.hidden = (index.data.hidden ?? 0) + 1;
      continue;
    }
    if (index.full) {
      index.data.partial = true;
      break;
    }
    const body = [
      a.contentsObj?.str,
      a.richText?.str,
      kind === 'freeText' && Array.isArray(a.textContent) ? a.textContent.join('\n') : undefined,
    ].find((v) => typeof v === 'string' && v.trim());
    // PDF.js resolves the actual glyphs under QuadPoints, including rotated pages.
    // A note's icon rectangle is never treated as a text selection.
    const quote = ['highlight', 'underline', 'strikeOut', 'squiggly'].includes(kind)
      ? a.overlaidText
      : undefined;
    index.add({
      id: a.id,
      kind,
      author: a.titleObj?.str,
      date: [a.modificationDate, a.creationDate].find((v) => v && !/^D:0{4}/.test(v)),
      body,
      quote,
      parentId,
      nearby: !quote && !parentId && kind === 'comment' ? nearbyLine(items, a.rect) : undefined,
      pdf: region(page.pageNumber, viewport, a.rect),
      state: a.stateModel === 'Review' && a.state ? a.state : undefined,
      visual:
        kind === 'ink' || kind === 'stamp' || kind === 'shape' || (!quote && !body) || undefined,
    });
  }
}

export async function openPdf(bytes: Uint8Array) {
  if (
    !bytes.length ||
    bytes.length > 24 * 1024 * 1024 ||
    !new TextDecoder().decode(bytes.subarray(0, 1024)).includes('%PDF-')
  )
    throw new Error('Invalid PDF');
  const { getDocumentProxy } = await import('unpdf');
  try {
    // PDF.js transfers the backing store. Never detach the live editor's bytes.
    const pdf = await getDocumentProxy(new Uint8Array(bytes), {
      verbosity: 0,
      useWorkerFetch: false,
      enableXfa: false,
      maxImageSize: 40_000_000,
      canvasMaxAreaInBytes: 64 * 1024 * 1024,
    });
    if (pdf.numPages > 300) {
      await pdf.loadingTask.destroy();
      throw new Error('Select a PDF with up to 300 pages');
    }
    return pdf;
  } catch (error) {
    if ((error as Error).name === 'PasswordException')
      throw new Error('Unlock the PDF before opening it');
    throw error;
  }
}

export async function pdfFeedback(bytes: Uint8Array, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const pdf = await openPdf(bytes);
  const index = new FeedbackIndex({ format: 'pdf', entries: [], pages: pdf.numPages });
  const pages: string[] = [];
  const failed = new Set<number>();
  let total = 0;
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      signal?.throwIfAborted();
      let text = '';
      try {
        const page = await pdf.getPage(n);
        let items: TextItems = [];
        try {
          items = (await page.getTextContent()).items;
          text = cleanText(
            items
              .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
              .join(''),
          );
          if (!text.trim()) (index.data.imagePages ??= []).push(n);
        } catch {
          failed.add(n);
        }
        try {
          readAnnotations(index, page, await page.getAnnotations({ intent: 'any' }), items);
        } catch {
          failed.add(n);
        }
        page.cleanup();
      } catch {
        failed.add(n);
      }
      if ((total += text.length) > 8_000_000) throw new Error('Incomplete document index');
      pages.push(text);
    }
    signal?.throwIfAborted();
    if (failed.size) {
      index.data.failedPages = [...failed];
      index.data.partial = true;
    }
    return { pages, feedback: index.data };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

export function pdfTextPage(
  { pages, feedback }: Awaited<ReturnType<typeof pdfFeedback>>,
  cursor = 0,
  query?: string,
) {
  function* source() {
    for (const [i, text] of pages.entries()) {
      if (!text.trim()) continue;
      if (query) yield* documentLines(text, i + 1);
      else yield { page: i + 1, text };
    }
  }
  const result = documentPage(source(), cursor, query);
  const blocks = result.blocks.map((block) => {
    const fragment = block.fragment as { offset: number } | undefined;
    return {
      ...block,
      page: block.page as number,
      text: block.text as string,
      offset: Number(block.offset ?? 0) + (fragment?.offset ?? 0),
    };
  });
  return {
    type: 'pdf',
    totalPages: pages.length,
    ...result,
    blocks,
    feedback: feedbackPreview(feedback, !query && !cursor),
  };
}
