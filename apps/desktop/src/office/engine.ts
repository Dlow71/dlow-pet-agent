import { unzipSync } from 'fflate';
import { officeFormat } from '../../../../packages/contracts/src/office';
import { refreshedChart } from '../../../../packages/contracts/src/chart-cache';
export { refreshedChart } from '../../../../packages/contracts/src/chart-cache';
import { coordinate, plan, type Indexed, type Piece, type Task } from './document';

const incomplete = () => new Error('Incomplete document index');
const conflict = () => new Error('Review scope changed');
const verification = () => new Error('File verification failed');

async function word(
  { bytes, edits, tracked, feedbackOnly, reviewOnly, preferQuickReview }: Task,
  onWordLayout?: () => void,
): Promise<Indexed> {
  const { allowCommentEdits, reviewParts, saveSimpleReview, verifyReview, reattachEdits } =
    await import('./word-review');
  if (reviewOnly && edits) throw new Error('This Word document is restricted to read-only review');
  const review = reviewParts(bytes, !reviewOnly || !!feedbackOnly);
  const feedback = review.feedback;
  if (feedbackOnly) return { pieces: [], feedback };
  // With hundreds of ranges the editor builds a large layout tree. Let the
  // reader see notes immediately and explicitly enter layout editing later.
  const quickReview =
    !reviewOnly &&
    preferQuickReview &&
    !edits &&
    feedback.entries.length >= 300 &&
    review.stories.has('word/document.xml');
  if (reviewOnly || quickReview) {
    const pieces: Piece[] = (review.stories.get('word/document.xml') ?? []).map((line, i) => ({
      at: { kind: 'docx', story: 'body', paragraph: String(i + 1) },
      key: 'readonly-' + i,
      sourceParagraph: i + 1,
      label: '¶ ' + (i + 1),
      text: line.text,
      ...(line.contents ? { contents: line.contents } : {}),
      readOnly: true,
    }));
    return { pieces, feedback, ...(quickReview ? { quickReview: true } : {}) };
  }
  if (preferQuickReview && !edits) onWordLayout?.();
  const { createYrsSession, saveYrsDocx } = await import('@betteroffice/docx/yrs');
  const doc = await createYrsSession();
  try {
    doc.seedFromDocx(bytes);
    const result = doc.readStories({ view: 'accepted', stories: ['body'], byRoot: true });
    if (!result.ok || result.truncated) throw incomplete();
    const { sessionId, paragraphs } = doc.paragraphIdentities();
    const order = new Map<string, number>();
    const interleaved = new Set<string>();
    const reserved = new Set<number>();
    const ambiguous = new Set<number>();
    for (const { session, source } of paragraphs) {
      if (!session || source?.partUri !== '/word/document.xml') continue;
      const n = source.paragraphOrdinal + 1;
      if (reserved.has(n)) ambiguous.add(n);
      reserved.add(n);
      order.set(session.story + '/' + session.paraId, n);
    }
    const pieces: Piece[] = [];
    const sourceLines = review.stories.get('word/document.xml');
    for (const section of result.stories) {
      if (!section.ok) throw incomplete();
      for (const p of section.paragraphs) {
        const at = {
          kind: 'docx' as const,
          paragraph: p.paraId,
          story: p.story,
          level: p.outlineLevel ?? undefined,
        };
        const key = p.story + '/' + p.paraId;
        const n = order.get(key);
        const sourceParagraph = n && !ambiguous.has(n) ? n : null;
        const contents = n ? sourceLines?.[n - 1]?.contents : undefined;
        if (sourceParagraph && sourceParagraph !== pieces.length + 1 && p.story === 'body')
          interleaved.add(key);
        pieces.push({
          at,
          key,
          sourceParagraph,
          label: sourceParagraph ? '¶ ' + sourceParagraph : '¶ —',
          text: p.text,
          ...(contents ? { contents } : {}),
          readOnly: !!contents || !!p.atoms.length || !p.text.trim(),
        });
      }
    }
    pieces.sort((a, b) => (a.sourceParagraph ?? Infinity) - (b.sourceParagraph ?? Infinity));
    allowCommentEdits(review, pieces);
    if (!edits) return { pieces, feedback };
    const batch = plan(pieces, edits);
    const proposals = batch.operations.map(({ part, offset, before, after }, i) => {
      if (part.at.kind !== 'docx') throw conflict();
      return {
        id: 'waven-' + i,
        op: 'replaceText' as const,
        paragraph: {
          kind: 'session' as const,
          paraId: part.at.paragraph,
          story: part.at.story,
          sessionId,
        },
        at: { offset },
        search: before,
        replaceWith: after,
        suggest: { author: 'Waven', date: new Date().toISOString() },
      };
    });
    const preview = doc.proposeChanges({ expectVersion: doc.version(), proposals });
    if (!preview.ok) throw conflict();
    if (!tracked) {
      const accepted = doc.setProposalStates({
        expectPreviewVersion: preview.snapshot.previewVersion,
        expectVersion: preview.snapshot.version,
        changes: proposals.map(({ id }) => ({ id, state: 'accepted' })),
      });
      if (
        !accepted.ok ||
        !doc.withdrawProposals({
          ids: proposals.map((p) => p.id),
          expectVersion: accepted.snapshot.version,
          expectPreviewVersion: accepted.snapshot.previewVersion,
        }).ok
      )
        throw conflict();
    }
    const edited = new Map<string, string>();
    const restore = new Set<string>();
    for (const { part, offset, before, after } of batch.operations) {
      if (part.at.kind !== 'docx') throw conflict();
      const range = part.commentRanges?.find(
        (r) => r.offset === offset && r.length === before.length,
      );
      if (!range) continue;
      const { story, paragraph: paraId } = part.at;
      // Yrs uses markup offsets: a tracked replacement includes both old and new runs.
      for (const id of range.ids) {
        edited.set('c-' + id, after);
        if (interleaved.has(part.key)) {
          restore.add(id);
          continue;
        }
        doc.setCommentRanges(id, [
          {
            story,
            start: { paraId, offset },
            end: { paraId, offset: offset + after.length + (tracked ? before.length : 0) },
          },
        ]);
      }
    }
    const simple =
      !tracked &&
      feedback.entries.length >= 300 &&
      edited.size === batch.operations.length &&
      batch.operations.every(({ part, offset }) =>
        part.commentRanges?.some((r) => r.offset === offset && r.ids.length === 1),
      );
    const output =
      (simple ? saveSimpleReview(bytes, edited) : undefined) ??
      reattachEdits((await saveYrsDocx(doc)).bytes, review, restore, edited);
    const opened = await word({ bytes: output, name: 'review.docx' });
    batch.verify(opened.pieces);
    verifyReview(feedback, opened.feedback!, edited);
    return { ...opened, bytes: output };
  } finally {
    doc.destroy();
  }
}

async function slides({ bytes, edits }: Task): Promise<Indexed> {
  const { initWasm, openPresentation } = await import('@betteroffice/pptx');
  await initWasm();
  const deck = openPresentation(bytes);
  try {
    const view = deck.readContent();
    if (!view.ok) throw incomplete();
    const pages = new Map(view.slides.map((s, n) => [s.id, s.hidden ? 0 : n + 1]));
    const pieces: Piece[] = [];
    for (const frame of view.stories) {
      const page = pages.get(frame.slideId);
      if (!page) continue;
      for (const [index, p] of frame.paragraphs.entries()) {
        const text = frame.text.substring(p.start, p.end);
        if (!text.trim()) continue;
        const at = {
          kind: 'pptx' as const,
          page,
          shape: frame.shapeId,
          story: frame.storyId,
          slide: frame.slideId,
          start: p.start,
        };
        pieces.push({
          at,
          key: JSON.stringify([at.slide, at.shape, at.story, index]),
          label: 'P' + page + ' · ¶ ' + (pieces.length + 1),
          text,
          readOnly: !p.editable || !!(p.fields.length + p.lineBreaks.length),
        });
      }
    }
    // Keep notes separate from visible slide stories. A whole-slide
    // selection, regular search or slide title query must not include notes.
    for (const [index, slide] of view.slides.entries()) {
      if (slide.hidden || !slide.notes?.trim()) continue;
      const page = index + 1;
      for (const [line, text] of slide.notes.split(/\r\n?|\n/).entries()) {
        if (!text.trim()) continue;
        pieces.push({
          at: { kind: 'speakerNote', slide: slide.id, page },
          key: JSON.stringify(['speakerNote', slide.id, line]),
          label: 'P' + page + ' · Notes ¶ ' + (line + 1),
          text,
          readOnly: true,
        });
      }
    }
    if (!edits) return { pieces };
    const batch = plan(pieces, edits);
    const steps = batch.operations
      .map(({ part, offset, before, after }) => {
        const a = part.at;
        if (a.kind !== 'pptx') throw conflict();
        const start = a.start + offset;
        return {
          op: 'replaceText' as const,
          text: after,
          expect: { text: before },
          target: {
            kind: 'range' as const,
            slideId: a.slide,
            shapeId: a.shape,
            storyId: a.story,
            start,
            end: start + before.length,
          },
        };
      })
      .sort((a, b) => b.target.start - a.target.start);
    if (!deck.applyEdits({ steps, source: 'agent', expectVersion: view.version }).ok)
      throw conflict();
    const output = deck.save();
    const reopened = await slides({ bytes: output, name: 'review.pptx' });
    batch.verify(reopened.pieces);
    return { ...reopened, bytes: output };
  } finally {
    deck.dispose();
  }
}

async function workbook({ bytes, edits }: Task): Promise<Indexed> {
  const { initWasm, openWorkbook } = await import('@betteroffice/xlsx');
  await initWasm();
  const book = openWorkbook(bytes);
  try {
    const result = book.exportStructured({
      maxCells: 50000,
      includeHiddenSheets: false,
      includeHiddenRows: false,
      includeHiddenColumns: false,
    });
    if (!result.ok || result.content.truncated) throw incomplete();
    const pieces: Piece[] = [];
    for (const sheet of result.content.sheets)
      for (const cell of sheet.cells) {
        const point = cell.anchor,
          value = cell.value;
        if (point.kind !== 'cell' || (!cell.formula && value.kind === 'empty')) continue;
        const text = cell.formula
          ? '=' + cell.formula
          : value.kind === 'bool'
            ? String(value.value).toUpperCase()
            : value.kind === 'text' || value.kind === 'number'
              ? String(value.value)
              : cell.displayText;
        const at = {
          kind: 'xlsx' as const,
          tab: point.sheet.index,
          sheet: point.sheet.sheetId,
          cell: point.a1,
          formula: !!cell.formula,
          numeric: value.kind === 'number' ? value.value : undefined,
          error:
            value.kind === 'error' ||
            cell.formulaResult === 'limited' ||
            cell.formulaResult === 'cycle',
        };
        pieces.push({
          at,
          key: at.tab + '!' + at.cell,
          label: point.sheet.name + '!' + at.cell,
          text,
          display: cell.displayText !== text ? cell.displayText : undefined,
          readOnly:
            value.kind === 'unavailable' || !!(cell.merge && !cell.merge.origin) || !text.trim(),
        });
      }
    if (!edits) return { pieces };
    const batch = plan(pieces, edits);
    const rows = new Map<number, { row: number; col: number; input: string }[]>();
    for (const {
      part: { at },
      after,
    } of batch.operations) {
      if (at.kind !== 'xlsx') throw conflict();
      const cells = rows.get(at.tab) ?? [];
      cells.push({ ...coordinate(at.cell), input: after });
      rows.set(at.tab, cells);
    }
    for (const [tab, cells] of rows) if (!book.editCells(tab, cells).applied) throw conflict();
    const calc = book.recalculate();
    if (calc.budgetExhausted || calc.limitedCells.length || calc.unevaluatedCells?.length)
      throw new Error('Unsupported formula');
    const saved = book.saveWithWarnings();
    if (saved.warnings.length) throw verification();
    const reopened = await workbook({ bytes: saved.bytes, name: 'review.xlsx' });
    batch.verify(reopened.pieces);
    return { ...reopened, bytes: saved.bytes };
  } finally {
    book.dispose();
  }
}

async function reference(task: Task): Promise<Indexed> {
  let sections: string[];
  let feedback: Indexed['feedback'];
  const pdf = /\.pdf$/i.test(task.name);
  if (pdf) {
    const { pdfFeedback } = await import('../../../../packages/capabilities/src/pdf-feedback');
    const result = await pdfFeedback(task.bytes);
    feedback = result.feedback;
    sections = result.pages;
    if (task.feedbackOnly) return { pieces: [], feedback };
  } else {
    if (task.bytes.length > 2 * 1024 * 1024) throw incomplete();
    sections = new TextDecoder('utf-8', { fatal: true }).decode(task.bytes).split(/\r?\n/);
  }
  const pieces: Piece[] = [];
  for (const [i, line] of sections.entries()) {
    if (!line.trim()) continue;
    for (let start = 0; start < line.length; start += 1800) {
      pieces.push({
        at: { kind: 'reference' },
        key: i + '-' + start,
        label: (pdf ? 'p. ' : 'L') + (i + 1),
        text: line.slice(start, start + 1800),
        readOnly: true,
      });
      if (pieces.length > 50000) throw incomplete();
    }
  }
  if (!pieces.length && !pdf) throw new Error('No readable text');
  return { pieces, feedback };
}

function verifyParts(source: Uint8Array, output: Uint8Array, scoped: boolean, pieces: Piece[]) {
  const extract = (data: Uint8Array) => {
    let size = 0;
    return unzipSync(data, {
      filter(entry) {
        if ((size += entry.originalSize) > 96 * 1024 * 1024) throw verification();
        return (
          !entry.name.endsWith('/') &&
          /\/(media|embeddings|slideMasters|slideLayouts|notesSlides|theme|charts)\/|^word\/(header|footer|footnotes|endnotes)/i.test(
            entry.name,
          )
        );
      },
    });
  };
  const old = extract(source),
    next = extract(output);
  let numeric: Map<string, number> | undefined;
  for (const [name, data] of Object.entries(old)) {
    const changed = next[name];
    if (!changed) throw verification();
    if (!scoped || (data.length === changed.length && data.every((v, i) => v === changed[i])))
      continue;
    if (/^xl\/charts\/chart\d+\.xml$/i.test(name)) {
      numeric ??= new Map(
        pieces.flatMap((p) =>
          p.at.kind === 'xlsx' && p.at.numeric !== undefined
            ? [[p.label, p.at.numeric] as const]
            : [],
        ),
      );
      const original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
      const expected = new TextEncoder().encode(refreshedChart(original, numeric));
      if (expected.length === changed.length && expected.every((v, i) => v === changed[i]))
        continue;
    }
    throw verification();
  }
}

export async function processFile(task: Task, onWordLayout?: () => void): Promise<Indexed> {
  const format = officeFormat(task.name);
  if (task.replies) {
    if (
      format !== 'docx' ||
      task.reviewOnly ||
      task.edits ||
      task.previous ||
      task.tracked ||
      task.compareWith ||
      task.feedbackOnly
    )
      throw verification();
    const { saveReplies } = await import('./word-review');
    const bytes = await saveReplies(task.bytes, task.replies);
    const reopened = await word({
      name: task.name,
      bytes,
      preferQuickReview: task.preferQuickReview,
    });
    const notes = reopened.feedback;
    if (
      !notes ||
      notes.partial ||
      !task.replies.items.every(({ commentId, text }) =>
        notes.entries.some(
          (entry) =>
            entry.parentId === commentId &&
            entry.author === task.replies!.author.trim() &&
            entry.body === text.replace(/\r\n?/g, '\n').trim(),
        ),
      )
    )
      throw verification();
    return { ...reopened, bytes };
  }
  if (task.tables) {
    if (format !== 'docx' || task.reviewOnly) throw verification();
    const { wordTables } = await import('../../../../packages/capabilities/src/word-tables');
    return { pieces: [], tables: wordTables(task.bytes) };
  }
  if (task.figures) {
    if (task.figures.kind !== 'file' && format !== 'docx') throw verification();
    const { slideImages } = await import('./slide-images');
    return { pieces: [], figures: await slideImages(task.bytes, task.figures) };
  }
  if (task.submission) {
    if (format !== 'docx') throw new Error('File verification failed');
    const { checkSubmission } = await import('./submission');
    return { pieces: [], submission: checkSubmission(task.bytes) };
  }
  if (!format) return reference(task);
  if (task.compareWith) {
    const { compareFiles } = await import('./comparison');
    const comparison = await compareFiles(
      format,
      task.compareWith,
      task.bytes,
      async (bytes) => (await processFile({ name: task.name, bytes })).pieces,
    );
    return { pieces: [], comparison };
  }
  const bytes =
    format === 'docx' && task.previous
      ? (await import('./word-review')).protectManualComments(task.previous, task.bytes)
      : task.bytes;
  const result = await { xlsx: workbook, pptx: slides, docx: word }[format](
    { ...task, bytes },
    onWordLayout,
  );
  if (result.pieces.length > 50000) throw incomplete();
  if (result.bytes) verifyParts(task.bytes, result.bytes, true, result.pieces);
  else if (task.previous) {
    verifyParts(task.previous, bytes, false, result.pieces);
    if (bytes !== task.bytes) result.bytes = bytes;
  }
  return result;
}
