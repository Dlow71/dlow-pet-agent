import { layoutTable, type SlideTable } from './slide-table';
import { designSpecs, slideLayout, type OfficeDesign, type SlideLayout } from './office-design';
import {
  ems,
  typeset,
  type Rect,
  type SlideElement,
  type SlideText,
  type TextRole,
} from './slide-type';

export type SlideCopy = {
  title: string;
  takeaway?: string;
  bullets: string[];
  layout?: SlideLayout;
  caption?: string;
  measures?: { label: string; value: string; detail?: string }[];
};
type PlanInput = {
  design: OfficeDesign;
  index: number;
  total: number;
  imageRatio?: number;
  table?: SlideTable;
  chart?: { kind: string; labels: string[]; series: { name: string }[] };
};
export type SlideIntent =
  Exclude<SlideLayout, 'auto'> | 'figure' | 'chart' | 'table' | 'metric' | 'measures' | 'reading';
export type SlidePlan = {
  intent: SlideIntent;
  paper: string;
  elements: SlideElement[];
  issue?:
    'comparison' | 'sequence' | 'media' | 'table' | 'title' | 'takeaway' | 'point' | 'caption';
};
const box = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const statistic = (s: string) =>
  ems(s) <= 12 &&
  !/[\r\n]/.test(s) &&
  /^(?:[+−\-约超近仅≈<>≤≥~$€¥￥]*\s*)?\d[\d.,，\s%％+=×÷*/−:～–—-]*(?:[a-zA-Z²³µ/]{1,9}|[\u3400-\u9fff]{1,5})?$/u.test(
    s.trim(),
  );

function choose(copy: SlideCopy, options: PlanInput): SlideIntent {
  const { title, takeaway = '', bullets } = copy;
  if (options.chart) return 'chart';
  if (options.table) return 'table';
  if (options.imageRatio) return copy.layout === 'opening' ? 'opening' : 'figure';
  if (copy.measures?.length) return 'measures';
  const layout = slideLayout(copy.layout);
  if (layout !== 'auto') return layout;
  if (statistic(takeaway) && bullets.length <= 3) return 'metric';
  if (
    !bullets.length ||
    (!options.index &&
      options.total > 1 &&
      ems(title) <= 29 &&
      bullets.length <= 3 &&
      bullets.every((p) => ems(p) <= 21) &&
      ems(takeaway) < 44)
  )
    return 'opening';
  // Use an explicit sequence only when ordered stages were requested. Two
  // short parallel observations can be read side by side without numbering.
  if (bullets.length === 2 && bullets.every((p) => ems(p) <= 49) && ems(takeaway) < 39)
    return 'comparison';
  if (bullets.length >= 5) return 'reading';
  return 'statement';
}

export function composeSlide(copy: SlideCopy, options: PlanInput): SlidePlan {
  if (
    options.imageRatio !== undefined &&
    !(Number.isFinite(options.imageRatio) && options.imageRatio > 0)
  )
    throw new Error('Invalid image aspect ratio');
  const suggested = choose(copy, options);
  const result = layoutSlide(copy, options, suggested);
  if (
    !result.issue ||
    suggested === 'chart' ||
    suggested === 'table' ||
    suggested === 'figure' ||
    suggested === 'reading' ||
    suggested === 'measures' ||
    (copy.layout && copy.layout !== 'auto')
  )
    return result;
  return layoutSlide(copy, options, 'reading');
}

function layoutSlide(copy: SlideCopy, options: PlanInput, intent: SlideIntent): SlidePlan {
  const { title, takeaway = '', bullets, caption } = copy;
  const { index, total, design } = options;
  const layout = slideLayout(copy.layout);
  const palette = designSpecs[design];
  const journal = design === 'journal',
    brief = design === 'brief';
  const opening = intent === 'opening';
  const { paper, ink, accent, muted } = opening ? palette.cover : palette;
  const elements: SlideElement[] = [];
  const plan: SlidePlan = { intent, paper, elements };
  const left = 56,
    width = 848;
  const bottom = caption ? 459 : 475;
  if (options.table && (options.imageRatio || options.chart || bullets.length || copy.measures))
    plan.issue = 'table';
  if (intent === 'comparison' && bullets.length !== 2) plan.issue = 'comparison';
  if (intent === 'sequence' && (bullets.length < 2 || bullets.length > 4)) plan.issue = 'sequence';
  if ((options.chart || options.imageRatio || options.table) && layout !== 'auto' && !opening)
    plan.issue = 'media';

  function rule(x: number, y: number, w: number, h = 0, color = palette.rule, stroke = 0.9) {
    elements.push({ kind: 'rule', x, y, w, h, color, stroke });
  }
  function place(
    text: string,
    role: TextRole,
    area: Rect,
    max: number,
    min: number,
    opts: Partial<Parameters<typeof typeset>[3]> = {},
  ) {
    const display = role === 'title' || role === 'takeaway';
    const t = typeset(text, role, area, {
      max,
      min,
      color: role === 'takeaway' ? accent : ink,
      serif: journal && display,
      bold: role === 'title' || (role === 'takeaway' && brief),
      ...opts,
    });
    if (t.overflow && role !== 'ordinal' && role !== 'folio') plan.issue ??= role;
    if (text.trim()) elements.push(t);
    return t;
  }
  function heading() {
    const t = place(title, 'title', box(left, 30, width, 99), journal ? 36 : 33, 22, {
      maxLines: 2,
    });
    t.h = Math.ceil(t.size * 1.43 * t.lines.length);
    return Math.min(145, t.y + t.h + 18);
  }
  // Equal type size for peers. Vary block heights with actual copy length
  // instead of shrinking a long row next to large, one-line neighbours.
  function stack(items: string[], area: Rect, max: number, min = 16, color = ink) {
    if (!items.length) return;
    const gap = items.length > 5 ? 9 : 16;
    const usable = area.h - (items.length - 1) * gap;
    const measure = (size: number) =>
      items.map((text) => typeset(text, 'point', area, { color, max: size, min: size }));
    const extent = (t: SlideText) => Math.ceil(t.lines.length * t.size * 1.39);
    let rows = measure(max),
      size = max;
    const height = () => rows.reduce((s, row) => s + extent(row), 0);
    while (size > min && height() > usable) rows = measure(--size);
    if (height() > usable) plan.issue ??= 'point';
    const space = Math.min(29, Math.max(gap, (area.h - height()) / Math.max(1, items.length - 1)));
    let y = area.y + Math.max(0, (area.h - height() - space * (items.length - 1)) * 0.5);
    for (const row of rows) {
      row.y = y;
      row.h = extent(row);
      elements.push(row);
      y += row.h + space;
    }
  }
  function across(items: string[], area: Rect, max: number, min = 16, center = false, color = ink) {
    if (!items.length) return;
    const gap = 36,
      col = (area.w + gap) / items.length - gap;
    const common = Math.min(
      ...items.map((text) => typeset(text, 'point', { ...area, w: col }, { max, min, color }).size),
    );
    const rows = items.map((p, i) =>
      place(p, 'point', box(area.x + i * (col + gap), area.y, col, area.h), common, common, {
        align: center ? 'center' : 'left',
        color,
      }),
    );
    const extent = (t: SlideText) => Math.ceil(t.lines.length * t.size * 1.38);
    const top = area.y + Math.max(0, (area.h - Math.max(...rows.map(extent))) / 2);
    for (const row of rows) {
      row.y = top;
      row.h = extent(row);
    }
  }

  if (opening && options.imageRatio) {
    const available = 418;
    const hero = place(title, 'title', box(left, 48, available, 205), journal ? 49 : 45, 27, {
      maxLines: 3,
    });
    const sub = takeaway && place(takeaway, 'takeaway', box(left, 270, available, 102), 22, 16);
    hero.h = Math.ceil(1.41 * hero.lines.length * hero.size);
    if (sub) sub.h = Math.ceil(1.41 * sub.lines.length * sub.size);
    const end = bullets.length ? 340 : bottom;
    hero.y = Math.max(35, (end + 40 - hero.h - (sub ? sub.h + 22 : 0)) / 2);
    if (sub) sub.y = hero.y + hero.h + 22;
    if ((sub || hero).y + (sub || hero).h > end - 2) plan.issue ??= 'title';
    if (bullets.length) stack(bullets, box(left, end + 2, available, bottom - end), 17, 15, muted);
    elements.push({ kind: 'media', ...box(493, 37, 430, bottom - 37) });
  } else if (intent === 'measures') {
    const start = heading();
    const entries = copy.measures!;
    const n = entries.length,
      space = 36,
      w = (width - space * (n - 1)) / n;
    const top = Math.max(start + 27, 147),
      details = entries.some((m) => m.detail);
    const room = box(0, 0, w, 107);
    const size = Math.min(
      ...entries.map(
        (m) =>
          typeset(m.value, 'point', room, {
            color: ink,
            max: n === 2 ? 72 : 56,
            min: 26,
            maxLines: 1,
            serif: journal,
            bold: brief,
          }).size,
      ),
    );
    for (const [i, m] of entries.entries()) {
      const x = left + (w + space) * i;
      place(m.label, 'point', box(x, top - 22, w, 60), 20, 15, { color: muted, maxLines: 2 });
      place(m.value, 'point', { ...room, x, y: top + 44 }, size, size, {
        color: n === 2 && i === 0 ? (journal ? palette.series[1] : ink) : accent,
        bold: brief,
        serif: journal,
        maxLines: 1,
      });
      if (m.detail) place(m.detail, 'point', box(x, top + 158, w, 70), 18, 14, { color: ink });
    }
    if (takeaway) {
      const y = top + (details ? 240 : 190);
      rule(left, y, width);
      place(takeaway, 'takeaway', box(left, y + 9, width, bottom - y - 9), 23, 15, {
        color: ink,
        serif: false,
        bold: false,
      });
    }
  } else if (opening) {
    const short = bullets.length <= 3 && bullets.every((s) => ems(s) <= 23);
    const center = !journal && !brief;
    const align = center ? 'center' : 'left';
    const end = bullets.length ? (short ? 333 : 271) : bottom - 8;
    const hero = place(
      title,
      'title',
      box(left, 40, width, end - (takeaway ? 134 : 52)),
      journal ? 57 : brief ? 59 : 50,
      28,
      { align, maxLines: 3 },
    );
    const sub =
      takeaway &&
      place(takeaway, 'takeaway', box(left, end - 91, width, 89), journal ? 26 : 24, 17, { align });
    hero.h = Math.ceil(hero.lines.length * hero.size * 1.4);
    if (sub) sub.h = Math.ceil(sub.lines.length * sub.size * 1.4);
    hero.y = Math.max(35, Math.floor((end + 50 - hero.h - (sub ? sub.h + 20 : 0)) / 2));
    if (sub) sub.y = hero.y + hero.h + 20;
    if ((sub || hero).y + (sub || hero).h > end - 4) plan.issue ??= sub ? 'takeaway' : 'title';
    if (bullets.length) {
      if (short) {
        rule(
          left,
          end + 8,
          width,
          0,
          brief ? '91A8F3' : journal ? accent : palette.rule,
          journal ? 1.6 : 1,
        );
        across(bullets, box(left, end + 21, width, bottom - end - 24), 18, 15, center, muted);
      } else stack(bullets, box(left, end + 2, width, bottom - end - 2), 20, 16, muted);
    }
  } else if (intent === 'chart' || intent === 'figure' || intent === 'table') {
    const start = heading();
    const largeChart =
      options.chart &&
      (options.chart.labels.length > 14 ||
        options.chart.series.length > 3 ||
        (options.chart.labels.some((s) => ems(s) > 10) && options.chart.kind !== 'bar'));
    const below = !!largeChart || (!bullets.length && !!takeaway);
    const notes = !!(takeaway || bullets.length);
    if (!notes || below) {
      const h = notes ? (bullets.length > 2 ? 146 : 91) : 0;
      if (takeaway) place(takeaway, 'takeaway', box(left, start - 7, width, 57), 22, 15);
      const y = start + (takeaway ? 63 : 4);
      const end = bottom - (bullets.length ? h + 9 : 0);
      const area = box(left, y, width, end - y);
      if (options.table) {
        const grid = layoutTable(area, options.table, design);
        if (!grid) plan.issue ??= 'table';
        else elements.push(grid);
      } else elements.push({ kind: 'media', ...area });
      if (bullets.length) across(bullets, box(left, bottom - h, width, h), 17, 14);
    } else {
      const span = options.imageRatio
        ? Math.min(552, Math.max(280, (bottom - start) * options.imageRatio))
        : 548;
      const x = left + span + 34,
        w = left + width - x;
      elements.push({ kind: 'media', ...box(left, start + 6, span, bottom - start - 6) });
      const lead =
        !!takeaway &&
        place(
          takeaway,
          'takeaway',
          box(x, start + 7, w, Math.round((bottom - start) * 0.45)),
          statistic(takeaway) ? 44 : 25,
          16,
          { bold: !journal, ...(statistic(takeaway) ? { maxLines: 1 } : {}) },
        );
      let top = start + 9;
      if (lead) {
        lead.h = Math.ceil(lead.size * 1.42 * lead.lines.length);
        lead.y += 12;
        top = lead.y + lead.h + 17;
      }
      if (bullets.length) {
        if (lead) rule(x, top - 1, w);
        stack(bullets, box(x, top + 11, w, bottom - top - 23), 18, 14, muted);
      }
    }
  } else if (intent === 'metric') {
    const start = heading();
    const h = bullets.length ? Math.round((bottom - start) * 0.55) : bottom - start - 20;
    place(takeaway, 'takeaway', box(left, start, width, h), 88, 44, {
      bold: !journal,
      maxLines: 1,
    });
    if (bullets.length) {
      rule(left, start + h + 4, width, 0, palette.rule);
      across(bullets, box(left, start + h + 18, width, bottom - start - h - 18), 21);
    }
  } else if (intent === 'comparison' || intent === 'sequence') {
    const start = heading(),
      ordered = intent === 'sequence';
    let top = start + 16;
    if (takeaway) {
      const lead = place(takeaway, 'takeaway', box(left, top, width, 122), ordered ? 28 : 32, 18);
      lead.h = Math.ceil(lead.size * 1.4 * lead.lines.length);
      top += lead.h + 26;
    }
    top = Math.max(top, takeaway ? 233 : 185);
    if (bullets.length >= 2 && bullets.length <= 4) {
      const step = (width + 36) / bullets.length;
      if (ordered) {
        bullets.forEach((_, i) => {
          const x = left + step * i;
          place(
            String(i + 1).padStart(2, '0'),
            'ordinal',
            box(x, top - 25, step - 36, 67),
            37,
            29,
            { color: accent, serif: journal, bold: brief },
          );
          rule(x, top + 54, step - 36, 0, palette.rule);
        });
        top += 66;
      } else {
        rule(left, top + 10, width, 0, palette.rule);
        top += 18;
      }
      across(bullets, box(left, top, width, bottom - top - 12), ordered ? 21 : 24);
    }
  } else if (intent === 'statement' && !bullets.length) {
    if (takeaway) {
      const start = heading();
      place(takeaway, 'takeaway', box(left, start, width, bottom - start), journal ? 47 : 43, 20);
    } else place(title, 'title', box(left, 50, width, bottom - 77), journal ? 59 : 51, 24);
  } else {
    const start = heading();
    const spacious =
      intent === 'statement' &&
      takeaway &&
      ems(takeaway) < 63 &&
      bullets.length <= 3 &&
      bullets.length > 0;
    if (spacious) {
      const x = left + 445;
      const y = start + 6,
        h = bottom - y - 19;
      place(takeaway, 'takeaway', box(left, y, 381, h), journal ? 36 : 32, 19);
      stack(bullets, box(x, y, width - 445, h), 21, 16);
    } else {
      let y = start + 4;
      if (takeaway) {
        const lead = place(takeaway, 'takeaway', box(left, y, width, 122), 27, 16);
        lead.h = Math.ceil(lead.size * 1.39 * lead.lines.length);
        y += lead.h + 19;
      }
      if (bullets.length <= 5)
        stack(bullets, box(left, y, width, bottom - y), intent === 'reading' ? 19 : 24);
      else {
        const n = Math.ceil(bullets.length / 2);
        stack(bullets.slice(0, n), box(left, y, 401, bottom - y), 18, 15);
        stack(bullets.slice(n), box(left + 447, y, 401, bottom - y), 18, 15);
      }
    }
  }
  if (caption)
    place(caption, 'caption', box(left, 474, 769, 45), 12, 11, { color: muted, maxLines: 2 });
  if (total > 1 && !opening)
    place(String(index + 1).padStart(2, '0'), 'folio', box(850, 482, 54, 27), 12, 12, {
      color: muted,
      align: 'right',
    });
  return plan;
}
