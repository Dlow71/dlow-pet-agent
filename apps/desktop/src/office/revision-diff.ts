import { diffArrays } from 'diff';

// Display spans never become edit coordinates. Keep grapheme clusters and
// decimal numbers intact, and compare the original strings without folding.
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const words = (s: string) => Array.from(segmenter.segment(s), ({ segment }) => segment);
export type RevisionRun = { before: string; after: string; change?: number };

function edges(a: string[], b: string[]): RevisionRun[] {
  let i = 0,
    left = a.length,
    right = b.length;
  while (i < left && i < right && a[i] === b[i]) i++;
  while (left > i && right > i && a[left - 1] === b[right - 1]) {
    left--;
    right--;
  }
  const prefix = a.slice(0, i).join(''),
    suffix = a.slice(left).join('');
  return [
    { before: prefix, after: prefix },
    { before: a.slice(i, left).join(''), after: b.slice(i, right).join(''), change: 1 },
    { before: suffix, after: suffix },
  ].filter((run) => run.before || run.after);
}

export function revisionRuns(before: string, after: string): RevisionRun[] {
  if (before === after) return [{ before, after }];
  if (!before || !after || before.length + after.length > 24000)
    return [{ before, after, change: 1 }];
  const a = words(before),
    b = words(after);
  // Long rewrites get one replacement bracketed by the unchanged edges.
  // Bound the work for a review containing many independent paragraphs.
  const limit = before.length + after.length > 6000 ? 48 : 96;
  if (Math.abs(a.length - b.length) > limit) return edges(a, b);
  const delta = diffArrays(a, b, { maxEditLength: limit });
  if (!delta) return edges(a, b);
  const runs: RevisionRun[] = [];
  let changes = 0;
  for (const [i, op] of delta.entries()) {
    const value = op.value.join('');
    const last = runs.at(-1);
    // Avoid treating a space between two edits as a separate context.
    const join = last?.change && i + 1 < delta.length && /^\s+$/u.test(value);
    const oldPart = op.added ? '' : value,
      newPart = op.removed ? '' : value;
    if (!op.added && !op.removed && !join) {
      runs.push({ before: value, after: value });
    } else if (last?.change) {
      last.before += oldPart;
      last.after += newPart;
    } else {
      runs.push({ before: oldPart, after: newPart, change: ++changes });
    }
  }
  return runs;
}
