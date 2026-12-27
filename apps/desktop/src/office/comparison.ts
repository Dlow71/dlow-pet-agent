import {
  feedbackLocation,
  type DocumentFeedback,
  type FeedbackEntry,
} from '../../../../packages/contracts/src/feedback';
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

type Remark = { type: 'Comment' | 'Reply'; author?: string; context?: string };
export type Change = {
  remark?: Remark;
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
  incompleteComments?: boolean;
};

type Line = {
  remark?: Remark;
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

// A save in another editor can renumber every comment. Compare visible
// comment texts by author and role, retaining multiplicity without guessing
// that two notes with the same numeric id refer to the same thing. Changing
// a note appears as a removal and an addition. Never target body text here.
function addRemarks(groups: Table, feedback: DocumentFeedback) {
  const counts = new Map<string, number>();
  const index = new Map(feedback.entries.map((e) => [e.id, e]));
  let incomplete = !!feedback.partial;
  for (const entry of feedback.entries) {
    if (entry.kind !== 'comment') continue;
    if (entry.visual || entry.clipped) incomplete = true;
    if (!entry.body || entry.clipped) continue;
    const parent = entry.parentId ? index.get(entry.parentId) : undefined;
    const type = entry.parentId ? 'Reply' : 'Comment';
    const key = remarkKey(type, entry.author, entry.body);
    const occurrence = (counts.get(key) ?? 0) + 1;
    counts.set(key, occurrence);
    const context = parent?.body ?? entry.quote;
    groups.set('remark/' + occurrence + '/' + key, [
      {
        text: entry.body,
        label: feedbackLocation(parent ?? entry) || '#' + entry.id.slice(2),
        remark: {
          type,
          author: entry.author,
          context:
            context && context.length > 100
              ? Array.from(context.slice(0, 200)).slice(0, 96).join('') + '…'
              : context,
        },
      },
    ]);
  }
  return incomplete;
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
  const { stories, feedback } = inspectWord(xml, false, (part, paragraphs, lines) => {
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
  return { groups, available: !!formats, incompleteComments: addRemarks(groups, feedback) };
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
        remark: (next ?? old)?.remark,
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
      ...(before.incompleteComments || after.incompleteComments
        ? { incompleteComments: true }
        : {}),
      ...(!before.available || !after.available ? { layoutUnavailable: true } : {}),
    };
  }
  return compareTables(group(await read(previous)), group(await read(current)));
}

function remarkKey(type: Remark['type'], author: string | undefined, text: string) {
  return JSON.stringify([type, author, text]);
}

// Ids are local to a Word file. Find the current thread by the same tuple
// used for the comparison, but never choose between identical replies.
// A location here is for reading only, never a target for paragraph edits.
export function remarkAnchors(changes: Change[], pieces: Piece[], feedback?: DocumentFeedback) {
  const anchors = new Map<number, string>();
  if (!feedback || feedback.partial || !changes.some((c) => c.remark && c.kind === 'added'))
    return anchors;
  const entries = new Map(feedback.entries.map((e) => [e.id, e]));
  if (entries.size !== feedback.entries.length) return anchors;
  const matches = new Map<string, FeedbackEntry | undefined>();
  for (const e of feedback.entries) {
    if (e.kind !== 'comment' || !e.body) continue;
    const key = remarkKey(e.parentId ? 'Reply' : 'Comment', e.author, e.body);
    matches.set(key, matches.has(key) || e.clipped || e.visual ? undefined : e);
  }
  changes.forEach((change, i) => {
    if (change.kind !== 'added' || !change.remark || !change.after) return;
    const e = matches.get(remarkKey(change.remark.type, change.remark.author, change.after));
    const root = e?.parentId ? entries.get(e.parentId) : e;
    if (
      root?.kind === 'comment' &&
      !root.parentId &&
      !root.visual &&
      !root.clipped &&
      root.word?.part === 'word/document.xml' &&
      feedbackLocation(root) === change.label &&
      wordParagraph(pieces, root.word.paragraph)?.text.replaceAll('\ufffc', '').trim()
    )
      anchors.set(i, root.id);
  });
  return anchors;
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
