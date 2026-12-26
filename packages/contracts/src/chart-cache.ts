import { cellName, coordinate } from './workbook';

type Value = string | number | boolean;
export type ChartUpdate = { updated: number; needsReview: boolean };
const decoded = (s: string) =>
  s
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
const encoded = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Refresh only existing points in one-dimensional, local A1 references.
// This also defines what Studio accepts when it verifies SDK edits against
// the original XML. Leave formatting, unsupported caches and gaps intact.
export function refreshedChart(
  xml: string,
  values: ReadonlyMap<string, Value>,
  report?: ChartUpdate,
) {
  const unsupported = () => {
    if (report) report.needsReview = true;
  };
  let matched = 0;
  const result = xml.replace(
    /<([\w.-]+:)?(num|str)Ref>\s*<\1f>([^<]+)<\/\1f>\s*<\1\2Cache>[\s\S]*?<\/\1\2Cache>\s*<\/\1\2Ref>/g,
    (series: string, _prefix: string | undefined, kind: string, formula: string) => {
      matched++;
      const range =
        /^(.+)!\$?([A-Z]{1,3})\$?([1-9]\d{0,6})(?::\$?([A-Z]{1,3})\$?([1-9]\d{0,6}))?$/.exec(
          formula,
        );
      if (!range) {
        unsupported();
        return series;
      }
      const sheet = decoded(range[1]).replace(/^'|'$/g, '').replaceAll("''", "'");
      if (/[[\]]/.test(sheet)) {
        unsupported();
        return series;
      }
      const first = coordinate(range[2] + range[3]);
      const last = range[4] ? coordinate(range[4] + range[5]) : first;
      const dx = last.col - first.col,
        dy = last.row - first.row;
      if ((dx && dy) || dx < 0 || dy < 0) {
        unsupported();
        return series;
      }
      const seen = new Set<number>();
      const changed = series.replace(
        /(<([\w.-]+:)?pt\s+idx=["'](\d+)["']>\s*<\2v>)([^<]*)(<\/\2v>\s*<\/\2pt>)/g,
        (
          raw: string,
          start: string,
          _ns: string | undefined,
          index: string,
          original: string,
          end: string,
        ) => {
          const i = Number(index);
          if (i > dx + dy || seen.has(i)) {
            unsupported();
            return raw;
          }
          seen.add(i);
          const key = sheet + '!' + cellName(first.row + (dy ? i : 0), first.col + (dx ? i : 0));
          const value = values.get(key);
          if (value === undefined) return raw;
          if (kind === 'num') {
            if (typeof value !== 'number' || !Number.isFinite(value)) {
              unsupported();
              return raw;
            }
            if (original.trim() && value === Number(original)) return raw;
          } else if (typeof value !== 'string') {
            unsupported();
            return raw;
          } else if (value === decoded(original)) return raw;
          if (report) report.updated++;
          return start + encoded(String(value)) + end;
        },
      );
      if (seen.size !== dx + dy + 1) unsupported();
      return changed;
    },
  );
  if (
    report &&
    (matched !== (xml.match(/<(?:[\w.-]+:)?(?:num|str|multiLvlStr)Ref\b/g)?.length ?? 0) ||
      !matched)
  )
    unsupported();
  return result;
}
