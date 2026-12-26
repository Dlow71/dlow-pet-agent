import type { OfficeFormat, Passage } from '../../../../packages/contracts/src/office';

export type Address =
  | { kind: 'docx'; paragraph: string; story: string; level?: number }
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
  display?: string;
}
export interface Slice extends Passage {
  key: string;
  offset: number;
  /** An external source has no address in the working document. */
  external?: string;
}
export type Patch = { selection: Slice; replacement: string };
export type Task = {
  name: string;
  bytes: Uint8Array;
  edits?: Patch[];
  tracked?: boolean;
  previous?: Uint8Array;
};
export type Indexed = { pieces: Piece[]; bytes?: Uint8Array };
export type Editor = {
  save: () => Promise<Uint8Array>;
  capture: (index: Piece[]) => Promise<Slice[]>;
  reveal: (piece: Piece) => Promise<void>;
};
export type EditorProps = {
  bytes: Uint8Array;
  ready: (api: Editor) => void;
  fail: () => void;
  change: () => void;
  save: () => void;
  zh: boolean;
};

export function select(piece: Piece, offset = 0, length = piece.text.length): Slice {
  const text = piece.text.slice(offset, offset + length);
  if (!text.trim() || offset < 0 || length !== text.length) throw new Error('Select text first');
  return {
    key: piece.key,
    offset,
    text,
    label: piece.label,
    editable: !piece.readOnly,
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
      part.readOnly ||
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

// Allow local A1 arithmetic only. Interpret ordinary strings literally, never as formulas.
export function validateCell(value: string, wasFormula: boolean) {
  const fail = () => {
    throw new Error('Unsupported formula');
  };
  if (value.length > 8192 || value.trim() !== value || /^[+@']|^-(?!\d)/.test(value)) fail();
  if (!value.startsWith('=')) {
    if (wasFormula) fail();
    return;
  }
  const token =
    /\s*(?:'[^'[\]|:\\]+'!|[\p{L}_][\p{L}\d_.]*!|(?:SUM|SUMIF|SUMIFS|AVERAGE|MIN|MAX|ROUND|ABS|IF|IFERROR|COUNT|COUNTA|COUNTIF|AND|OR|NOT|SUMPRODUCT|INDEX|MATCH|VLOOKUP|XLOOKUP|DATE|YEAR|MONTH|DAY|LEN|TEXT)(?=\s*\()|\$?[A-Z]{1,3}\$?[1-9]\d{0,6}(?![\p{L}\d_.(])|TRUE|FALSE|"[^"]*"|\d+(?:\.\d+)?|[()+\-*/%^&,:=<>])/iuy;
  if (value === '=') fail();
  for (let pos = 1; pos < value.length; pos = token.lastIndex) {
    token.lastIndex = pos;
    if (!token.test(value)) fail();
  }
}

export function cellName(row: number, col: number) {
  let name = '';
  for (let c = col + 1; c > 0; c = Math.floor((c - 1) / 26))
    name = String.fromCharCode(65 + ((c - 1) % 26)) + name;
  return name + (row + 1);
}
export function coordinate(cell: string) {
  const match = /^([A-Z]+)(\d+)$/.exec(cell);
  if (!match) throw new Error('Cannot locate selection');
  return {
    row: Number(match[2]) - 1,
    col: [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1,
  };
}
export function warnings(format: OfficeFormat, before: string, after: string) {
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
