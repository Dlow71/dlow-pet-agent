// Some CJK PDFs paint alternating fallback fonts in separate passes. For
// example, 本科 ... 文 and 毕业论 share one baseline. PDF.js can insert a
// synthetic space the width of the missing glyphs in each pass. Repair only
// unambiguous runs; never reorder a whole page into rows across columns.
type Run = {
  str: string;
  hasEOL: boolean;
  dir: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
};

function interleaved(line: Run[]) {
  if (line.length < 2 || line.length > 512) return;
  const ink = line.filter((r) => r.str.trim());
  if (ink.length < 2 || !ink.some((r, i) => i && r.transform[4] < ink[i - 1].transform[4])) return;
  if (
    !ink.some((r) => /\p{Script=Han}/u.test(r.str)) ||
    !ink.some((r) => r.fontName !== ink[0].fontName)
  )
    return;
  for (const r of ink) {
    const [a, b, c, d, x, y] = r.transform;
    if (
      r.dir !== 'ltr' ||
      b ||
      c ||
      a <= 0 ||
      d <= 0 ||
      r.width <= 0 ||
      r.height <= 0 ||
      ![a, b, c, d, x, y, r.width, r.height].every(Number.isFinite)
    )
      return;
  }
  const sorted = [...ink].sort((a, b) => a.transform[4] - b.transform[4]);
  let right = -Infinity,
    lastColumn = -Infinity;
  let text = '';
  for (let i = 0; i < sorted.length; i++) {
    const run = sorted[i];
    const gap = run.transform[4] - right;
    const em = Math.min(run.height, sorted[i - 1]?.height ?? run.height);
    // Overprinting (including shadows), overlapping layers and jumps
    // between distinct columns do not establish a reliable reading order.
    if (gap < -em * 0.1) return;
    if (i && gap > em * 2.5) lastColumn = run.transform[4];
    if (ink[i].transform[4] < lastColumn) return;
    if (i && gap > em * 0.17 && !/\s$/.test(sorted[i - 1].str) && !/^\s/.test(run.str)) text += ' ';
    text += run.str;
    right = run.transform[4] + run.width;
  }
  // A gap at the boundary can belong to the *next* baseline, for
  // example the folio next to a footer. Never fuse it to a data value.
  const prefix = line[0].str.trim() ? '' : line[0].str;
  const suffix = line[line.length - 1].str.trim() ? '' : line[line.length - 1].str;
  return prefix + text + suffix;
}

export function pdfReadingText(items: ReadonlyArray<Run | { type: string }>) {
  const parts: string[] = [];
  const line: Run[] = [];
  let y = 0;
  const flush = () => {
    if (!line.length) return;
    parts.push(interleaved(line) ?? line.map((r) => r.str).join(''));
    line.length = 0;
  };
  for (const item of items) {
    if (!('str' in item)) {
      flush();
      continue;
    }
    if (item.str) {
      const baseline = item.transform[5];
      if (line.length && Math.abs(baseline - y) > 0.55) flush();
      if (!line.length) y = baseline;
      line.push(item);
    }
    if (item.hasEOL) {
      flush();
      parts.push('\n');
    }
  }
  flush();
  return parts.join('');
}
