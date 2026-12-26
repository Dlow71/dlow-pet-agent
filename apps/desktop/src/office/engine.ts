import { unzipSync } from 'fflate';
import { officeFormat } from '../../../../packages/contracts/src/office';
import { cellName, coordinate, plan, type Indexed, type Piece, type Task } from './document';

const incomplete = () => new Error('Incomplete document index');
const conflict = () => new Error('Review scope changed');
const verification = () => new Error('File verification failed');

async function word({ bytes, edits, tracked }: Task): Promise<Indexed> {
  const { createYrsSession, saveYrsDocx } = await import('@betteroffice/docx/yrs');
  const doc = await createYrsSession();
  try {
    doc.seedFromDocx(bytes);
    const result = doc.readStories({ view: 'accepted', stories: ['body'], byRoot: true });
    if (!result.ok || result.truncated) throw incomplete();
    const pieces: Piece[] = [];
    for (const section of result.stories) {
      if (!section.ok) throw incomplete();
      for (const p of section.paragraphs) {
        const at = {
          kind: 'docx' as const,
          paragraph: p.paraId,
          story: p.story,
          level: p.outlineLevel ?? undefined,
        };
        pieces.push({
          at,
          key: p.story + '/' + p.paraId,
          label: '¶ ' + (pieces.length + 1),
          text: p.text,
          readOnly: !!p.atoms.length || !p.text.trim(),
        });
      }
    }
    if (!edits) return { pieces };
    const batch = plan(pieces, edits);
    const sessionId = doc.paragraphIdentities().sessionId;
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
    const saved = await saveYrsDocx(doc);
    const opened = await word({ bytes: saved.bytes, name: 'review.docx' });
    batch.verify(opened.pieces);
    return { ...opened, bytes: saved.bytes };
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
    const result = book.exportStructured({ maxCells: 50000 });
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
  const pdf = /\.pdf$/i.test(task.name);
  if (pdf) {
    const { getDocumentProxy, extractText } = await import('unpdf');
    const file = await getDocumentProxy(task.bytes);
    try {
      if (file.numPages > 300) throw incomplete();
      sections = (await extractText(file)).text;
    } finally {
      await file.loadingTask.destroy();
    }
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
  if (!pieces.length) throw new Error('No readable text');
  return { pieces };
}

// Recalculation can update numeric chart caches. Derive the only permitted XML
// from the old chart and the reopened cells. Every other byte must still match.
export function refreshedChart(xml: string, values: Map<string, number>) {
  return xml.replace(
    /<c:numRef>\s*<c:f>([^<]+)<\/c:f>\s*<c:numCache>[\s\S]*?<\/c:numCache>\s*<\/c:numRef>/g,
    (series, formula: string) => {
      const range = /^(.*?)!\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)$/.exec(formula);
      if (!range) return series;
      const sheet = range[1]
        .replaceAll('&apos;', "'")
        .replaceAll('&amp;', '&')
        .replace(/^'|'$/g, '')
        .replaceAll("''", "'");
      const first = coordinate(range[2] + range[3]),
        last = coordinate(range[4] + range[5]);
      const dx = last.col - first.col,
        dy = last.row - first.row;
      if ((dx && dy) || dx < 0 || dy < 0) return series;
      return series.replace(
        /(<c:pt idx="(\d+)">\s*<c:v>)([^<]*)(<\/c:v>\s*<\/c:pt>)/g,
        (raw: string, start: string, index: string, original: string, end: string) => {
          const i = Number(index);
          if (i > dx + dy) return raw;
          const key = sheet + '!' + cellName(first.row + (dy ? i : 0), first.col + (dx ? i : 0));
          const value = values.get(key);
          return value === undefined || !Number.isFinite(value) || value === Number(original)
            ? raw
            : start + String(value) + end;
        },
      );
    },
  );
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

export async function processFile(task: Task): Promise<Indexed> {
  const format = officeFormat(task.name);
  if (!format) return reference(task);
  const result = await { xlsx: workbook, pptx: slides, docx: word }[format](task);
  if (result.pieces.length > 50000) throw incomplete();
  if (result.bytes) verifyParts(task.bytes, result.bytes, true, result.pieces);
  else if (task.previous) verifyParts(task.previous, task.bytes, false, result.pieces);
  return result;
}
