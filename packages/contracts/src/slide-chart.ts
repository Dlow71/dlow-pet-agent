import { ems } from './slide-type';
export type SlideChart = {
  kind: 'line' | 'column' | 'bar';
  labels: string[];
  percentDigits?: number;
  series: { name: string; values: number[] }[];
};

const label = (s: unknown, max: number) =>
  typeof s === 'string' &&
  !!s.trim() &&
  s.trim() === s &&
  s.length <= max &&
  !/[\p{Cc}\uFFFE\uFFFF\p{Cs}\u2028\u2029]/u.test(s);

export function validateChart(chart: SlideChart) {
  if (
    !chart ||
    !['line', 'column', 'bar'].includes(chart.kind) ||
    (chart.percentDigits !== undefined &&
      (!Number.isInteger(chart.percentDigits) ||
        chart.percentDigits < 0 ||
        chart.percentDigits > 6)) ||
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

export type ChartKind = SlideChart['kind'];
export type ChartCheck =
  | { chart: SlideChart; problem?: undefined }
  | { problem: string; chart?: undefined; r?: number; c?: number };

function parseCell(input: string | number) {
  const s = String(input).trim().replace(/^−/, '-');
  const hit = /^([+-]?(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d+))?)([%％])?$/.exec(s);
  if (!hit) return;
  const number = hit[1].replaceAll(',', '');
  // Avoid converting a long identifier to an imprecise floating-point
  // number or rounding a small nonzero percentage label to 0%.
  if (number.replace(/\D/g, '').replace(/^0+/, '').length > 15 || (hit[2]?.length ?? 0) > 6) return;
  const percent = !!hit[3];
  const value = Number(number + (percent ? 'e-2' : ''));
  if (!Number.isFinite(value)) return;
  return { value, percent, digits: hit[2]?.length ?? 0 };
}

// Derive the chart again at export from only the chosen cells. Never turn
// a blank, localized ambiguous value or formula into a made-up zero.
export function chartFromRows(rows: (number | string)[][], kind: ChartKind): ChartCheck {
  const range = 'Choose 2–24 data rows and 2–6 columns for a chart.';
  if (
    !['bar', 'line', 'column'].includes(kind) ||
    rows.length < 3 ||
    rows.length > 25 ||
    rows[0].length < 2 ||
    rows[0].length > 6 ||
    rows.some((r) => r.length !== rows[0].length)
  )
    return { problem: range };
  // Keep the local proof within the same cell limits as the host. Report
  // source coordinates even for the first column and the header row.
  for (const [r, row] of rows.entries()) {
    const c = row.findIndex(
      (value) =>
        typeof value === 'string' &&
        (value.length > 80 || /[\p{Cc}\u2028\u2029\uFFFE\uFFFF\p{Cs}]/u.test(value)),
    );
    if (c >= 0) return { problem: 'Use single-line chart cells of up to 80 characters.', r, c };
  }
  const labels = rows.slice(1).map((row) => String(row[0]).trim());
  const series = rows[0]
    .slice(1)
    .map((name) => ({ name: String(name).trim(), values: [] as number[] }));
  const heading = 'Use distinct, short category labels and column headings.';
  if (!String(rows[0][0]).trim()) return { problem: heading, r: 0, c: 0 };
  const headers = series.map((s) => s.name);
  const col = headers.findIndex((s, i) => !label(s, 48) || headers.indexOf(s) !== i);
  if (col >= 0) return { problem: heading, r: 0, c: col + 1 };
  const row = labels.findIndex((s, i) => !label(s, 32) || labels.indexOf(s) !== i);
  if (row >= 0) return { problem: heading, r: row + 1, c: 0 };
  let percent: boolean | undefined,
    digits = 0;
  for (let r = 1; r < rows.length; r++) {
    for (let c = 1; c < rows[r].length; c++) {
      const cell = parseCell(rows[r][c]);
      if (!cell)
        return {
          problem:
            'A value is missing or is not a plain number. Check the marked cell or use a table.',
          r,
          c,
        };
      if (percent !== undefined && cell.percent !== percent)
        return { problem: 'Choose either percentages or plain numbers for one chart.', r, c };
      percent = cell.percent;
      digits = Math.max(digits, cell.digits);
      series[c - 1].values.push(cell.value);
    }
  }
  try {
    const chart = validateChart({
      kind,
      labels,
      series,
      ...(percent ? { percentDigits: digits } : {}),
    });
    return { chart };
  } catch {
    return { problem: heading };
  }
}

export const percentFormat = (digits: number) =>
  '0' + (digits > 0 ? '.' + '0'.repeat(digits) : '') + '%';
export const chartNumber = (v: number, chart: SlideChart, digits?: number) => {
  if (chart.percentDigits !== undefined)
    return (v * 100).toFixed(digits ?? chart.percentDigits) + '%';
  if (digits !== undefined && digits <= 6) return v.toFixed(digits);
  return String(v);
};

export function chartStyle(chart: SlideChart, width: number) {
  const { series } = chart;
  const n = chart.labels.length;
  const line = chart.kind === 'line',
    horizontal = chart.kind === 'bar';
  const values = series.flatMap((s) => s.values);
  const countFormat =
    chart.percentDigits === undefined &&
    values.every(Number.isInteger) &&
    Math.max(...values.map(Math.abs)) >= 1000;
  const decimals = Math.max(
    ...values.map((v) => {
      const s = String(v);
      return s.includes('e') ? 10 : (s.split('.')[1]?.length ?? 0);
    }),
  );
  const dataFormat =
    chart.percentDigits !== undefined
      ? percentFormat(chart.percentDigits)
      : countFormat
        ? '#,##0'
        : decimals > 0 && decimals <= 4
          ? '0.' + '0'.repeat(decimals)
          : 'General';
  const min = Math.min(...values),
    max = Math.max(...values);
  const baseline = min >= 0 && max > 0 && (!line || min <= 0.4 * max);
  const step = baseline ? 10 ** Math.floor(Math.log10(max / 5)) : 0;
  const major = [1, 2, 2.5, 5, 10].map((d) => d * step).find((n) => n > 0 && n >= max / 5);
  const tickDigits =
    chart.percentDigits === undefined
      ? undefined
      : major
        ? (major * 100).toFixed(8).split('.')[1].replace(/0+$/, '').length
        : Math.min(8, chart.percentDigits + 1);
  const sparse =
    values.length <= 10 &&
    (!line || series.length === 1) &&
    values.every(
      (n) =>
        chartNumber(n, chart).length <= 8 &&
        (horizontal || ems(chartNumber(n, chart)) * 12 + 7 < (width - 76) / values.length),
    );
  // Exterior value labels already supply exact numbers. Gridlines can
  // cut straight through those labels in both PowerPoint and Impress.
  const grid = !sparse;
  const ceiling =
    sparse && major ? Number((Math.ceil(max / major + 0.32) * major).toPrecision(12)) : undefined;
  const longest = Math.max(...chart.labels.map(ems));
  // Keep month names level when there is room for them; an arbitrary cutoff
  // by category count made 1月 ... 12月 needlessly hard to scan.
  const crowded = !horizontal && longest * 12 + 8 > (width - 78) / n;
  const labelSize = crowded || n > 16 ? 10 : 12;
  return {
    n,
    line,
    horizontal,
    values,
    countFormat,
    decimals,
    dataFormat,
    min,
    max,
    baseline,
    major,
    sparse,
    crowded,
    labelSize,
    tickDigits,
    grid,
    ceiling,
    longest,
  };
}
