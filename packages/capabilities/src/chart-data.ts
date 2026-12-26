import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom';
import { elements, parse } from './office-xml';

export type SlideChart = {
  kind: 'line' | 'column' | 'bar';
  labels: string[];
  series: { name: string; values: number[] }[];
};

export const CHART = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const label = (s: unknown, max: number) =>
  typeof s === 'string' &&
  !!s.trim() &&
  s.trim() === s &&
  s.length <= max &&
  !/[\x00-\x1f]/.test(s);

export function validateChart(chart: SlideChart) {
  if (
    !chart ||
    !['line', 'column', 'bar'].includes(chart.kind) ||
    !Array.isArray(chart.labels) ||
    chart.labels.length < 2 ||
    chart.labels.length > 24 ||
    !chart.labels.every((s) => label(s, 32)) ||
    new Set(chart.labels).size !== chart.labels.length ||
    !Array.isArray(chart.series) ||
    chart.series.length < 1 ||
    chart.series.length > 5 ||
    !chart.series.every(
      (s) =>
        s &&
        label(s.name, 48) &&
        Array.isArray(s.values) &&
        s.values.length === chart.labels.length &&
        s.values.every((n) => Number.isFinite(n)),
    ) ||
    new Set(chart.series.map((s) => s.name)).size !== chart.series.length
  )
    throw new Error(
      'Use 2–24 distinct category labels, 1–5 named series, and one finite value per label in each series',
    );
  return chart;
}

const nodes = (element: XmlDocument | XmlElement, name: string) => elements(element, CHART, name);

// A missing value in an imported chart is a gap, never a zero. The chart's
// displayed cache is distinct from the source workbook, which may be private.
function cached(root: XmlElement | undefined) {
  const map = new Map<number, string>();
  if (!root || nodes(root, 'lvl').length > 1) return;
  const count = Number(nodes(root, 'ptCount')[0]?.getAttribute('val'));
  if (!Number.isSafeInteger(count) || count < 1 || count > 4000) return;
  for (const point of nodes(root, 'pt')) {
    const index = Number(point.getAttribute('idx'));
    const value = nodes(point, 'v')[0]?.textContent;
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= count ||
      map.has(index) ||
      value == null ||
      value.length > 120
    )
      return;
    map.set(index, value);
  }
  return Array.from({ length: count }, (_, i) => map.get(i) ?? null);
}

export function* chartSeries(bytes: Uint8Array) {
  const xml = parse(bytes);
  const series = nodes(xml, 'ser');
  if (series.length > 100) throw new Error('Chart exceeds the series limit');
  for (const [index, item] of series.entries()) {
    const tx = nodes(item, 'tx')[0];
    const name = tx ? (nodes(tx, 'v')[0]?.textContent ?? '') : '';
    const cat = cached(nodes(item, 'cat')[0]);
    const val = cached(nodes(item, 'val')[0]);
    if (
      !cat ||
      !val ||
      cat.length !== val.length ||
      name.length > 160 ||
      val.some((v) => v !== null && (!v.trim() || !Number.isFinite(Number(v))))
    )
      throw new Error('Chart data unavailable');
    // Only label a chart type when it is unambiguous.
    const parent = item.parentNode as XmlElement;
    const chart =
      parent.localName === 'lineChart'
        ? 'line'
        : parent.localName === 'barChart'
          ? nodes(parent, 'barDir')[0]?.getAttribute('val') === 'bar'
            ? 'bar'
            : 'column'
          : parent.localName;
    for (let offset = 0; offset < cat.length; offset += 24) {
      yield {
        kind: 'chartSeries' as const,
        chart,
        series: index + 1,
        name,
        offset,
        labels: cat.slice(offset, offset + 24),
        values: val.slice(offset, offset + 24).map((v) => (v === null ? null : Number(v))),
        source: 'chartCache',
      };
    }
  }
  if (!series.length) throw new Error('Chart data unavailable');
}
