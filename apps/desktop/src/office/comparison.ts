import { wordParagraph, type Piece } from './document';
import {
  formatKeys,
  type FormatKey,
} from '../../../../packages/capabilities/src/word-format-options';
import type { WordLayout } from '../../../../packages/capabilities/src/word-layout';
import type { OfficeFormat } from '../../../../packages/contracts/src/office';

export type LayoutDifference = {
  key: FormatKey | 'styleId';
  before?: string | number | null;
  after?: string | number | null;
};

export type Change = {
  formatting?: LayoutDifference[];
  before?: string;
  after?: string;
  label: string;
  previousLabel?: string;
  key?: string;
  bodyIndex?: number;
  previousResult?: string;
  result?: string;
  kind: 'added' | 'removed' | 'edited' | 'result' | 'formatted';
  notes?: boolean;
};
export type Comparison = {
  changes: Change[];
  total: number;
  truncated: boolean;
  layoutUnavailable?: boolean;
};

type Line = {
  layout?: WordLayout;
  label: string;
  text: string;
  key?: string;
  bodyIndex?: number;
  result?: string;
  notes?: boolean;
};
type Table = Map<string, Line[]>;
const key = (p: Piece) => (p.at.kind === 'xlsx' ? p.label : p.key);

function group(pieces: Piece[]) {
  const table: Table = new Map();
  for (const piece of pieces) {
    const { text, label, at } = piece;
    const id = key(piece);
    const result =
      at.kind === 'xlsx' && at.formula
        ? at.numeric !== undefined
          ? String(at.numeric)
          : piece.display
        : undefined;
    table.set(id, [
      {
        key: piece.key,
        label,
        text,
        result,
        ...(at.kind === 'speakerNote' ? { notes: true } : {}),
      },
    ]);
  }
  return table;
}

async function wordLines(bytes: Uint8Array) {
  const [{ reviewXml }, { inspectWord }, { layoutReader }] = await Promise.all([
    import('./word-review'),
    import('../../../../packages/capabilities/src/word-feedback'),
    import('../../../../packages/capabilities/src/word-layout'),
  ]);
  const xml = reviewXml(bytes, true);
  const groups: Table = new Map();
  let formats: (WordLayout | undefined)[] | undefined;
  const { stories } = inspectWord(xml, false, (part, paragraphs, lines) => {
    if (part !== 'word/document.xml') return;
    try {
      const read = layoutReader(xml.get('word/styles.xml'));
      formats = paragraphs.map((p, i) => (lines[i]?.text.trim() ? read(p).info : undefined));
    } catch {
      // A malformed or oversized style sheet should not hide text differences.
      formats = undefined;
    }
  });
  for (const [part, rows] of stories) {
    const main = part === 'word/document.xml';
    const prefix = main ? '' : part.replace(/^word\//, '').replace(/\.xml$/, '') + ' · ';
    groups.set(
      part,
      rows.map(({ text }, index) => ({
        label: prefix + '¶ ' + (index + 1),
        text,
        ...(main ? { bodyIndex: index, layout: formats?.[index] } : {}),
      })),
    );
  }
  return { groups, available: !!formats };
}
function compareLayout(a?: WordLayout, b?: WordLayout) {
  if (!a || !b) return;
  const changed: LayoutDifference[] = [];
  if (a.styleId !== b.styleId)
    changed.push({ key: 'styleId', before: a.styleId, after: b.styleId });
  for (const key of formatKeys) {
    const before = a.mixed?.includes(key) ? null : a.format[key];
    const after = b.mixed?.includes(key) ? null : b.format[key];
    if (before !== after) changed.push({ key, before, after });
  }
  return changed.length ? changed : undefined;
}

// Align unchanged paragraphs using unique common anchors in document order.
// A long insertion in a thesis must not shift every comparison below it.
// Equal prefix/suffix runs also preserve repeated headings and blank lines.
export function align(left: Line[], right: Line[]) {
  let lead = 0,
    l = left.length,
    r = right.length;
  while (lead < l && lead < r && left[lead].text === right[lead].text) lead++;
  while (l > lead && r > lead && left[l - 1].text === right[r - 1].text) {
    l--;
    r--;
  }
  const unique = (lines: Line[], end: number) => {
    const entries = new Map<string, number>();
    for (let i = lead; i < end; i++) {
      const s = lines[i].text;
      if (s.trim()) entries.set(s, entries.has(s) ? -1 : i);
    }
    return entries;
  };
  const positions = unique(right, r);
  const seq: { i: number; j: number; previous: number }[] = [];
  const tails: number[] = [];
  for (const [s, i] of unique(left, l)) {
    const j = positions.get(s);
    if (i < 0 || j === undefined || j < 0) continue;
    let a = 0,
      b = tails.length;
    while (a < b) {
      const mid = (a + b) >>> 1;
      if (seq[tails[mid]].j < j) a = mid + 1;
      else b = mid;
    }
    seq.push({ i, j, previous: a ? tails[a - 1] : -1 });
    tails[a] = seq.length - 1;
  }
  const anchors = [{ i: l, j: r }];
  for (let t = tails.at(-1) ?? -1; t >= 0; t = seq[t].previous) anchors.push(seq[t]);
  let a = lead,
    b = lead;
  const pairs: [Line | undefined, Line | undefined][] = [];
  // Equal words can still have different formatting. Keep these pairs in
  // reading order, including repeated text next to an insertion.
  function same(x: number, y: number) {
    if (left[x].layout && right[y].layout) pairs.push([left[x], right[y]]);
  }
  for (let n = 0; n < lead; n++) same(n, n);
  for (const { i, j } of anchors.reverse()) {
    // Repeated text surrounding a unique anchor is still safe to align locally.
    while (a < i && b < j && left[a].text === right[b].text) {
      same(a, b);
      a++;
      b++;
    }
    let x = i,
      y = j;
    while (x > a && y > b && left[x - 1].text === right[y - 1].text) {
      x--;
      y--;
    }
    while (a < x || b < y)
      pairs.push([a < x ? left[a++] : undefined, b < y ? right[b++] : undefined]);
    while (x < i && y < j) same(x++, y++);
    if (i < l && j < r) same(i, j);
    a = i + 1;
    b = j + 1;
  }
  for (let n = 0; n < left.length - l; n++) same(l + n, r + n);
  return pairs;
}

export function compareTables(before: Table, after: Table, word = false): Comparison {
  let total = 0,
    size = 0;
  const changes: Change[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id) ?? [],
      b = after.get(id) ?? [];
    const pairs = word ? align(a, b) : [[a[0], b[0]]];
    for (const [old, next] of pairs) {
      const formatting = word ? compareLayout(old?.layout, next?.layout) : undefined;
      if (old?.text === next?.text && old?.result === next?.result && !formatting) continue;
      if (!old?.text.trim() && !next?.text.trim() && !old?.result && !next?.result) continue;
      total++;
      size +=
        (old?.text.length ?? 0) +
        (next?.text.length ?? 0) +
        (old?.result?.length ?? 0) +
        (next?.result?.length ?? 0) +
        (formatting ? JSON.stringify(formatting).length : 0);
      if (total > 5000 || size > 3_000_000) continue;
      const label = (next ?? old)!.label;
      changes.push({
        label,
        key: next?.key,
        bodyIndex: next?.bodyIndex,
        notes: next?.notes || old?.notes,
        previousLabel: old?.label !== label ? old?.label : undefined,
        before: old?.text,
        after: next?.text,
        previousResult: old?.result,
        result: next?.result,
        ...(formatting ? { formatting } : {}),
        kind: !next
          ? 'removed'
          : !old
            ? 'added'
            : old.text !== next.text
              ? 'edited'
              : formatting
                ? 'formatted'
                : 'result',
      });
    }
  }
  return { changes, total, truncated: changes.length < total };
}

export async function compareFiles(
  format: OfficeFormat,
  previous: Uint8Array,
  current: Uint8Array,
  read: (data: Uint8Array) => Promise<Piece[]>,
) {
  if (format === 'docx') {
    const before = await wordLines(previous),
      after = await wordLines(current);
    return {
      ...compareTables(before.groups, after.groups, true),
      ...(!before.available || !after.available ? { layoutUnavailable: true } : {}),
    };
  }
  return compareTables(group(await read(previous)), group(await read(current)));
}

// The editor and raw Word reader may disagree about complex field text.
// Offer navigation and per-item undo only when the current text verifies.
export function targets(changes: Change[], pieces: Piece[]) {
  const index = new Map(pieces.map((p) => [p.key, p]));
  return changes.map((c) => {
    const found =
      c.bodyIndex !== undefined
        ? wordParagraph(pieces, c.bodyIndex + 1)
        : c.key !== undefined
          ? index.get(c.key)
          : undefined;
    return found?.text === c.after ? found : undefined;
  });
}

export function difference(before: string, after: string) {
  const a = Array.from(before),
    b = Array.from(after);
  let start = 0,
    left = a.length,
    right = b.length;
  while (start < left && start < right && a[start] === b[start]) start++;
  while (left > start && right > start && a[left - 1] === b[right - 1]) {
    left--;
    right--;
  }
  return {
    prefix: a.slice(0, start).join(''),
    removed: a.slice(start, left).join(''),
    inserted: b.slice(start, right).join(''),
    suffix: a.slice(left).join(''),
  };
}
