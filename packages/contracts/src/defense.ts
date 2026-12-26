export type DefenseSlide = {
  title: string;
  takeaway: string;
  points: string[];
  notes: string;
  sources: number[];
};
export function defensePlan(input: unknown, count: number): DefenseSlide[] {
  const line = (s: unknown, max: number): s is string =>
    typeof s === 'string' && !!s.trim() && s.length <= max && !/[\x00-\x1f]/.test(s);
  if (!Array.isArray(input) || input.length < 1 || input.length > 12)
    throw new Error('Invalid slide outline');
  return input.map((s: DefenseSlide) => {
    if (
      !s ||
      !line(s.title, 58) ||
      !line(s.takeaway, 104) ||
      !line(s.notes, 1200) ||
      !Array.isArray(s.points) ||
      s.points.length < 1 ||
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
      takeaway: s.takeaway,
      points: s.points,
      notes: s.notes,
      sources: [...new Set(s.sources)],
    };
  });
}
export function defenseAnswer(raw: string, count: number): DefenseSlide[] {
  try {
    return defensePlan(
      JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')).slides,
      count,
    );
  } catch {
    throw new Error('Invalid slide outline');
  }
}
