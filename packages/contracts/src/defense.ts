import { slideLayout, type SlideLayout } from './office-design';
import type { SlideCopy } from './slide-layout';

export type DefenseSlide = {
  layout?: SlideLayout;
  title: string;
  caption?: string;
  takeaway: string;
  points: string[];
  notes: string;
  sources: number[];
};
export function defensePlan(input: unknown, count: number): DefenseSlide[] {
  const line = (s: unknown, max: number): s is string =>
    typeof s === 'string' &&
    !!s.trim() &&
    s.length <= max &&
    !/[\x00-\x1f\uFFFE\uFFFF\p{Cs}]/u.test(s);
  if (!Array.isArray(input) || input.length < 1 || input.length > 12)
    throw new Error('Invalid slide outline');
  return input.map((s: DefenseSlide) => {
    if (
      !s ||
      !line(s.title, 58) ||
      (s.caption !== undefined && !line(s.caption, 108)) ||
      (s.takeaway !== '' && !line(s.takeaway, 104)) ||
      typeof s.notes !== 'string' ||
      (s.notes !== '' && !line(s.notes.replace(/\n/g, ' '), 1200)) ||
      !Array.isArray(s.points) ||
      s.points.length > 3 ||
      !s.points.every((p) => line(p, 80)) ||
      !Array.isArray(s.sources) ||
      s.sources.length < 1 ||
      s.sources.length > 8 ||
      !s.sources.every((n) => Number.isInteger(n) && n >= 1 && n <= count)
    )
      throw new Error('Invalid slide outline');
    return {
      title: s.title,
      ...(s.caption ? { caption: s.caption } : {}),
      ...(s.layout === undefined ? {} : { layout: slideLayout(s.layout) }),
      takeaway: s.takeaway,
      points: s.points,
      notes: s.notes,
      sources: [...new Set(s.sources)],
    };
  });
}
export function defenseAnswer(raw: string, count: number): DefenseSlide[] {
  try {
    const pages = defensePlan(
      JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')).slides,
      count,
    );
    // Manual drafts may be visual-only. A model outline must include the requested narration.
    if (pages.some((page) => !page.notes)) throw new Error('Missing speaker notes');
    return pages;
  } catch {
    throw new Error('Invalid slide outline');
  }
}

export function defenseCopy(page: DefenseSlide, zh: boolean): SlideCopy {
  return {
    title: page.title,
    layout: page.layout,
    takeaway: page.takeaway || undefined,
    bullets: page.points,
    caption: [
      page.caption,
      (zh ? '资料  ' : 'Sources  ') + page.sources.map((n) => '[' + n + ']').join('  '),
    ]
      .filter(Boolean)
      .join('　·　'),
  };
}
