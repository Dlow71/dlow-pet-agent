import { validateCell } from '../../../../packages/contracts/src/workbook';
export { validateCell, coordinate, cellName } from '../../../../packages/contracts/src/workbook';
import type { DocumentFeedback } from '../../../../packages/contracts/src/feedback';
import type { DeskFormat, Passage, OfficeSource } from '../../../../packages/contracts/src/office';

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
  key: string;
  label: string;
  text: string;
  readOnly?: boolean;
  /** Only these exact anchors are writable in an otherwise protected paragraph. */
  commentRanges?: { offset: number; length: number; ids: string[] }[];
  display?: string;
}
export interface Slice extends Passage {
  key: string;
  offset: number;
  /** An external source has no address in the working document. */
  external?: string;
  feedback?: boolean;
  feedbackId?: string;
  /** Local link from a reviewer note to its editable Word excerpt. */
  reviewAnchor?: string;
  feedbackOrigin?: { name: string; source: OfficeSource };
  pdfPage?: number;
}
export type Patch = { selection: Slice; replacement: string };
export type Task = {
  name: string;
  bytes: Uint8Array;
  edits?: Patch[];
  tracked?: boolean;
  previous?: Uint8Array;
  compareWith?: Uint8Array;
  feedbackOnly?: boolean;
  reviewOnly?: boolean;
  preferQuickReview?: boolean;
};
export type Indexed = {
  comparison?: import('./comparison').Comparison;
  quickReview?: boolean;
  pieces: Piece[];
  bytes?: Uint8Array;
  feedback?: DocumentFeedback;
};
export type Editor = {
  save: () => Promise<Uint8Array>;
  capture: (index: Piece[]) => Promise<Slice[]>;
  reveal: (piece: Piece, comment?: string) => Promise<void>;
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
    !piece.readOnly ||
    !!piece.commentRanges?.some((r) => r.offset === offset && r.length === length)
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
  const changed = (re: RegExp) =>
    JSON.stringify(before.match(re)) !== JSON.stringify(after.match(re));
  const result: string[] = [];
  if (
    changed(
      /[+−-]?\d+(?:[,.]\d+)*[%％]?|[零〇一二三四五六七八九十百千万亿两]+(?=名|人|次|个|例|家|年|月|日|倍|组|成)/g,
    )
  )
    result.push('Check changed numbers');
  if (changed(/[\[［][\d,，、–\-\s]+[\]］]/g)) result.push('Check changed citations');
  if (format === 'pptx' && after.length > before.length) result.push('Check text box fit');
  if (format === 'xlsx' && after.startsWith('=')) result.push('Check formula');
  return result;
}
