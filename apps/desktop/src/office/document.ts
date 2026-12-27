import { changedUnit } from '../../../../packages/contracts/src/measurements';
import { checkClaim, wordingAdded } from '../../../../packages/contracts/src/writing';
import { validateCell } from '../../../../packages/contracts/src/workbook';
export { validateCell, coordinate, cellName } from '../../../../packages/contracts/src/workbook';
import type { DocumentFeedback } from '../../../../packages/contracts/src/feedback';
import type {
  DeskFormat,
  OfficeVersion,
  Passage,
  ResearchSource,
} from '../../../../packages/contracts/src/office';

export type Address =
  | { kind: 'docx'; paragraph: string; story: string; level?: number }
  | { kind: 'speakerNote'; slide: string; page: number }
  | { kind: 'pptx'; slide: string; page: number; shape: string; story: string; start: number }
  | {
      kind: 'xlsx';
      sheet: string;
      tab: number;
      cell: string;
      formula: boolean;
      error: boolean;
      numeric?: number;
    }
  | { kind: 'reference' };

export interface Piece {
  at: Address;
  /** One-based source w:p ordinal. Null when the editor has no unique XML anchor. */
  sourceParagraph?: number | null;
  /** Generated Word TOC. The optional jump is a source ordinal, never an array index. */
  contents?: { target?: number };
  key: string;
  label: string;
  text: string;
  readOnly?: boolean;
  /** Only these exact anchors are writable in an otherwise protected paragraph. */
  commentRanges?: { offset: number; length: number; ids: string[] }[];
  display?: string;
}
// The editor groups table cells into separate stories. Its iteration order
// is not the source paragraph order. An absent source anchor must never
// redirect a mark to the following paragraph.
export function wordParagraph(pieces: Piece[], n: number) {
  if (!Number.isSafeInteger(n) || n < 1) return;
  const direct = pieces[n - 1];
  if (
    direct?.at.kind === 'docx' &&
    (direct.sourceParagraph === undefined || direct.sourceParagraph === n)
  )
    return direct;
  let lo = 0,
    hi = pieces.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    const at = pieces[m].sourceParagraph ?? Infinity;
    if (at === n) return pieces[m];
    if (at < n) lo = m + 1;
    else hi = m;
  }
}

export type ComparedVersion = OfficeVersion | 'origin' | 'base';

export interface Slice extends Passage {
  key: string;
  offset: number;
  /** An external source has no address in the working document. */
  external?: string;
  /** Used for a single review scope. Never included as evidence or a chat attachment. */
  styleOnly?: true;
  /** A gap, including a hidden or blank outer edge, would shrink the Excel selection. */
  incompleteRange?: true;
  /** A change in a pair of verified local versions. Never part of an edit. */
  comparison?: { version: ComparedVersion; index: number };
  feedback?: boolean;
  feedbackId?: string;
  /** Local link from a reviewer note to its editable Word excerpt. */
  reviewAnchor?: string;
  feedbackOrigin?: ResearchSource;
  pdfPage?: number;
}
export type Patch = { selection: Slice; replacement: string };
export type Task = {
  name: string;
  bytes: Uint8Array;
  edits?: Patch[];
  replies?: {
    author: string;
    items: import('../../../../packages/contracts/src/word-replies').WordReply[];
  };
  tracked?: boolean;
  previous?: Uint8Array;
  compareWith?: Uint8Array;
  feedbackOnly?: boolean;
  submission?: boolean;
  tables?: boolean;
  figures?: import('./slide-images').FigureJob;
  reviewOnly?: boolean;
  preferQuickReview?: boolean;
};
export type Indexed = {
  submission?: import('./submission').Submission;
  tables?: import('../../../../packages/capabilities/src/word-tables').WordTables;
  figures?: import('./slide-images').FigureResult;
  comparison?: import('./comparison').Comparison;
  quickReview?: boolean;
  pieces: Piece[];
  bytes?: Uint8Array;
  feedback?: DocumentFeedback;
};
export type Editor = {
  save: () => Promise<Uint8Array>;
  capture: (index: Piece[]) => Promise<Slice[]>;
  reveal: (piece: Piece, comment?: string, pictureParagraph?: string) => Promise<void>;
};
export type EditorProps = {
  bytes: Uint8Array;
  ready: (api: Editor) => void;
  fail: () => void;
  change: () => void;
  save: () => void;
  zh: boolean;
  showFeedback?: (id?: string) => void;
  readText?: (paragraph?: string) => void;
};

function canEdit(piece: Piece, offset: number, length: number) {
  return (
    !piece.contents &&
    (!piece.readOnly ||
      !!piece.commentRanges?.some((r) => r.offset === offset && r.length === length))
  );
}

export function select(piece: Piece, offset = 0, length = piece.text.length): Slice {
  const text = piece.text.slice(offset, offset + length);
  if (!text.trim() || offset < 0 || length !== text.length) throw new Error('Select text first');
  return {
    key: piece.key,
    offset,
    text,
    label: piece.label,
    editable: canEdit(piece, offset, length),
    display: piece.display,
  };
}

export function selectSheetCells(pieces: Piece[], keys: ReadonlySet<string>): Slice[] {
  const cells = pieces.filter((p) => keys.has(p.key) && p.text.trim()).map((p) => select(p));
  if (cells.length !== keys.size) {
    for (const cell of cells) cell.incompleteRange = true;
  }
  return cells;
}

export function plan(pieces: Piece[], edits: Patch[]) {
  const replacements = new Map<string, string>();
  const lookup = new Map(pieces.map((p) => [p.key, p]));
  if (!edits.length || edits.length > 24 || lookup.size !== pieces.length)
    throw new Error('Review scope changed');
  const operations = edits.map(({ selection: s, replacement }) => {
    const part = lookup.get(s.key);
    const end = s.offset + s.text.length;
    if (
      !part ||
      !canEdit(part, s.offset, s.text.length) ||
      !s.editable ||
      s.styleOnly ||
      s.external ||
      replacements.has(s.key) ||
      !Number.isInteger(s.offset) ||
      s.offset < 0 ||
      !s.text.trim() ||
      part.text.slice(s.offset, end) !== s.text ||
      !replacement.trim() ||
      replacement.length > 12000 ||
      /[\x00-\x1f]/.test(replacement) ||
      replacement === s.text
    )
      throw new Error('Review scope changed');
    if (part.at.kind === 'xlsx') {
      if (s.offset || s.text !== part.text) throw new Error('Select the entire cell');
      validateCell(replacement, part.at.formula);
    }
    replacements.set(part.key, part.text.slice(0, s.offset) + replacement + part.text.slice(end));
    return { part, offset: s.offset, before: s.text, after: replacement };
  });
  return {
    operations,
    verify(after: Piece[]) {
      if (
        after.length !== pieces.length ||
        after.some((p, i) => {
          const old = pieces[i];
          return (
            p.key !== old.key ||
            p.text !== (replacements.get(old.key) ?? old.text) ||
            (p.at.kind === 'xlsx' &&
              p.at.error &&
              (old.at.kind !== 'xlsx' || !old.at.error || replacements.has(old.key)))
          );
        })
      )
        throw new Error('File verification failed');
    },
  };
}

export function warnings(format: DeskFormat, before: string, after: string) {
  const fullWidth = /[０-９＋－．，％]/gu;
  const fold = (value: string) =>
    value.replace(fullWidth, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const prev = fold(before),
    next = fold(after);
  const changed = (re: RegExp) => JSON.stringify(prev.match(re)) !== JSON.stringify(next.match(re));
  const result: string[] = [];
  if (
    changed(
      /[+−-]?\d+(?:[,.]\d+)*[%％]?|[零〇一二三四五六七八九十百千万亿两]+(?=名|人|次|个|例|家|年|月|日|倍|组|成)/g,
    )
  )
    result.push('Check changed numbers');
  if (changed(/[\[［][\d,，、–\-\s]+[\]］]/g)) result.push('Check changed citations');
  if (format === 'docx' || format === 'pptx') {
    if (changedUnit(before, after)) result.push('Check the units or time basis');
    if (checkClaim(before, after)) result.push('Check the strength or direction of the claim');
    if (wordingAdded(before, after)) result.push('Review the added stock phrasing');
  }
  if (format === 'pptx' && after.length > before.length) result.push('Check text box fit');
  if (format === 'xlsx' && after.startsWith('=')) result.push('Check formula');
  return result;
}
