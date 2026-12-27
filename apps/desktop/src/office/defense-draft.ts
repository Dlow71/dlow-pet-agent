import { defenseCopy, type DefenseSlide } from '../../../../packages/contracts/src/defense';
import { numberedCaption } from '../../../../packages/contracts/src/numbered-objects';
import type { OfficeDesign } from '../../../../packages/contracts/src/office-design';
import { composeSlide, type SlidePlan } from '../../../../packages/contracts/src/slide-layout';

import type { SlideChart } from '../../../../packages/contracts/src/slide-chart';
import { checkChart, selectedTable, type TableChoice, type SheetRange } from './slide-tables';
import type { Illustrated } from './slide-images';
export type DraftSlide = DefenseSlide & { picture?: Illustrated; table?: TableChoice };
export function rangeSlide(range: SheetRange): DraftSlide {
  return {
    title: range.title,
    points: [],
    takeaway: '',
    notes: '',
    sources: [1],
    table: range.table,
  };
}
type Excerpt = { text: string; display?: string };
export type DeckView = {
  index: number;
  design: OfficeDesign;
  preview: boolean;
  groupRange?: boolean;
};
export const initialView: DeckView = { index: 0, design: 'academic', preview: true };
const separate = new Intl.Segmenter('zh', { granularity: 'sentence' });
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const comparable = (s: string) =>
  s
    .trim()
    .replace(/[。.;；]+$/u, '')
    .toLowerCase();

function sentences(text: string) {
  const parts: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const { segment } of separate.segment(line)) {
      const s = oneLine(segment);
      if (!s) continue;
      const last = parts.at(-1);
      if (last && /(?:\b(?:Mr|Ms|Dr|Mrs|Prof|Fig|No|e\.g|i\.e|et al)|\b[A-Z])\.$/iu.test(last))
        parts[parts.length - 1] += ' ' + s;
      else parts.push(s);
    }
  }
  return parts;
}

// Extract whole sentences rather than silently cutting an observation in
// half (possibly just before a qualification). All details stay in the draft.
export function excerptSlide(source: Excerpt, id: number): DefenseSlide {
  const parts = sentences(source.text);
  const first = parts.shift() ?? '';
  let title = first;
  if (title.length > 58) {
    // A long first sentence may contain final qualifications. Don't turn
    // its opening clause into an assertion without the rest.
    title = '';
    parts.unshift(first);
  }
  const notes = oneLine(source.text);
  const display = oneLine(source.display ?? '');
  const values = [...new Set([comparable(title)])];
  const take = (limit: number) => {
    while (parts.length && values.includes(comparable(parts[0]))) parts.shift();
    if (!parts.length || parts[0].length > limit) return '';
    const value = parts.shift()!;
    values.push(comparable(value));
    return value;
  };
  const takeaway = take(104);
  const points: string[] = [];
  for (let i = 0; i < 3; i++) {
    const value = take(80);
    if (!value) break;
    points.push(value);
  }
  const distinct = display && comparable(display) !== comparable(notes);
  return {
    title,
    takeaway: takeaway || (!points.length && distinct && display.length <= 104 ? display : ''),
    points,
    notes: distinct ? notes + '\n' + display : notes,
    sources: [id],
  };
}

// A subset must not inherit a claim like "all 24 hours" from the caption.
// Use just the exhibit number. Keep its full label and coordinates in notes.
function exhibit(page: DraftSlide, zh: boolean) {
  const { table, picture } = page;
  const label = table?.caption || picture?.origin?.caption || '';
  const id = numberedCaption(label, table ? 'table' : 'figure')?.label;
  const number = id && id.length <= 22 ? id : '';
  if (
    table &&
    (table.rows.length !== table.data.length - 1 || table.columns.length !== table.data[0].length)
  )
    return number ? number + (zh ? '（节选）' : ' (excerpt)') : zh ? '表格节选' : 'Table excerpt';
  return number;
}

export function cleanSlide(page: DraftSlide, zh: boolean): DraftSlide {
  return {
    ...page,
    title: page.title.trim(),
    caption: [exhibit(page, zh), page.caption?.trim()].filter(Boolean).join('　·　') || undefined,
    takeaway: page.takeaway.trim(),
    points: page.points.map((p) => p.trim()).filter(Boolean),
    notes: page.notes.replace(/\r\n?/g, '\n').trim(),
  };
}

export function inspectSlide(
  draft: DraftSlide,
  design: OfficeDesign,
  index: number,
  total: number,
  zh: boolean,
) {
  const page = cleanSlide(draft, zh);
  function check() {
    if (!page.title || page.title.length > 58)
      return 'Give this slide a title of up to 58 characters.';
    if ((page.caption?.length ?? 0) > 108) return 'Shorten the footnote on this slide.';
    if (page.takeaway.length > 104) return 'Keep the takeaway within 104 characters.';
    if (page.table && (page.picture || page.points.length))
      return 'Move supporting points to notes before adding a table.';
    if (
      page.table &&
      !page.table.chart &&
      (!page.table.rows.length || page.table.rows.length > 7 || page.table.columns.length < 2)
    )
      return 'Choose 1–7 data rows and 2–6 columns.';
    if (page.points.length > 3 || page.points.some((s) => s.length > 80))
      return 'Use up to three points of 80 characters each. Move detail into notes.';
    if (page.sources.length < 1 || page.sources.length > 8) return 'Choose one to eight sources.';
    if (
      [page.title, page.takeaway, page.caption ?? '', ...page.points].some((s) =>
        /[\x00-\x1f\uFFFE\uFFFF\p{Cs}]/u.test(s),
      ) ||
      /[\x00-\x09\x0b-\x1f\uFFFE\uFFFF\p{Cs}]/u.test(page.notes)
    )
      return 'Remove the unsupported character or tab.';
  }
  const problem = check();
  if (problem) return { problem };
  const data = page.table && checkChart(page.table);
  if (data?.problem) return { problem: data.problem };
  const chart = data?.chart;
  const plan = composeSlide(defenseCopy(page, zh), {
    design,
    index,
    total,
    table: page.table && !chart ? selectedTable(page.table) : undefined,
    chart,
    imageRatio: page.picture ? page.picture.width / page.picture.height : undefined,
  });
  if (plan.issue === 'table')
    return { problem: 'The table is too wide. Select fewer columns or shorter cells.' };
  if (plan.issue === 'comparison') return { problem: 'Comparison needs two supporting points.' };
  if (plan.issue === 'sequence') return { problem: 'Sequence needs two or three steps.' };
  if (plan.issue)
    return {
      problem: 'The text does not fit. Try Auto, split the slide or move details into notes.',
    };
  const plot = chart ? { chart, design } : undefined;
  if (page.notes.length > 1200)
    return {
      plan,
      plot,
      problem: 'Shorten the speaker notes to 1,200 characters or split the slide.',
    };
  return { plan, plot };
}
export type Proof = {
  problem?: string;
  plan?: SlidePlan;
  plot?: { chart: SlideChart; design: OfficeDesign };
};

// A reversible action in the editor. Preserve complete phrases and their
// units, and keep the same sources even if the text is split across slides.
export function splitNotes(input: DraftSlide) {
  const notes = input.notes.trim();
  if (notes.length <= 1200) return;
  const head = notes.slice(0, 1200);
  const endings = [...head.matchAll(/[。！?！？；;\n]|\.(?=\s)/gu)];
  const last = endings.at(-1);
  const breaks = last ?? [...head.matchAll(/[\s，,、]/gu)].at(-1);
  if (!breaks) return;
  const end = breaks.index + 1;
  const first = notes.slice(0, end).trim(),
    second = notes.slice(end).trim();
  if (!first || !second) return;
  const extra = excerptSlide({ text: second }, input.sources[0]);
  return [
    { ...input, notes: first },
    { ...extra, sources: [...input.sources] },
  ];
}

export function moveToNotes(input: DraftSlide): DraftSlide {
  const details = input.points.map((s) => s.trim()).filter(Boolean);
  const notes = [input.notes.trim()];
  for (const point of details) if (!notes.some((n) => n.includes(point))) notes.push(point);
  return { ...input, layout: 'auto', points: [], notes: notes.filter(Boolean).join('\n') };
}
