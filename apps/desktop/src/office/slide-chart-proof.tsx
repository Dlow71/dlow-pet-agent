import { designSpecs } from '../../../../packages/contracts/src/office-design';
import {
  chartNumber,
  chartStyle,
  type SlideChart,
} from '../../../../packages/contracts/src/slide-chart';
import { ems, type Rect } from '../../../../packages/contracts/src/slide-type';
import type { Proof } from './defense-draft';

// SVG is a proof only. The PPTX uses editable native axes, marks and an
// embedded workbook. Keep positions by category, including a genuine zero.
function scale(chart: SlideChart, style: ReturnType<typeof chartStyle>) {
  const { min, max, line, baseline, sparse } = style;
  const start = line && !baseline && min > 0 && min !== max ? min : Math.min(0, min);
  const end = Math.max(0, max);
  const target = (end - start || 1) / 5;
  const step = 10 ** Math.floor(Math.log10(target));
  const interval =
    style.major ?? [1, 2, 2.5, 5, 10].map((n) => n * step).find((n) => n >= target) ?? target;
  const lo = Math.floor(start / interval - (line && start > 0 ? 0.2 : 0));
  const hi = Math.max(
    lo + 1,
    style.ceiling
      ? Math.round(style.ceiling / interval)
      : Math.ceil(end / interval + (sparse && end > 0 ? 0.32 : 0)),
  );
  const span = hi - lo;
  const fraction = (v: number) => (v / interval - lo) / span;
  const digits = style.tickDigits;
  const ticks = Array.from({ length: span + 1 }, (_, i) => {
    const v = Number(((lo + i) * interval).toPrecision(15));
    const label =
      style.countFormat && Number.isInteger(v)
        ? v.toLocaleString('en-US')
        : chartNumber(v, chart, digits);
    return { at: i / span, label };
  });
  return { ticks, fraction };
}
function fitted(text: string, size: number, width: number) {
  return ems(text) * size > width
    ? { textLength: Math.max(1, width), lengthAdjust: 'spacingAndGlyphs' as const }
    : {};
}

export function ChartProof({
  plot,
  area,
  font,
}: {
  plot: NonNullable<Proof['plot']>;
  area: Rect;
  font: string;
}) {
  const { chart, design } = plot;
  const { series, labels } = chart;
  const style = chartStyle(chart, area.w);
  const { ticks, fraction } = scale(chart, style);
  const { line, horizontal, n, sparse, longest, labelSize, crowded } = style;
  const colors = designSpecs[design];
  const swatches = series.map((s) => ems(s.name) * 12 + 34);
  const total = swatches.reduce((s, x) => s + x, 0);
  const factor = Math.min(1, (area.w - 16) / total);
  const labelWidth = Math.max(...ticks.map((t) => ems(t.label) * 11));
  const left = horizontal
    ? Math.min(area.w * 0.4, Math.max(40, longest * labelSize + 20)) +
      (style.min < 0 && sparse ? 52 : 0)
    : Math.max(42, labelWidth + 16, crowded ? Math.min(104, longest * 6) : 0);
  const xEnd =
    area.w - (horizontal && sparse ? 78 : Math.max(22, horizontal ? labelWidth / 2 + 7 : 0));
  const top = horizontal ? 25 : 18;
  const yEnd =
    area.h -
    (horizontal ? 33 : 51) -
    (crowded ? Math.min(68, longest * 5) : 0) -
    (style.min < 0 && sparse && !horizontal ? 12 : 0);
  const w = xEnd - left,
    h = yEnd - top;
  const slot = (horizontal ? h : w) / n;
  const stride = slot / (series.length + (n <= 4 ? 1 : 0.6));
  const center = (i: number) => (horizontal ? top : left) + (i + 0.5) * slot;
  const coord = (v: number) => (horizontal ? left + w * fraction(v) : yEnd - h * fraction(v));
  const zero = coord(0);
  const number = (v: number) =>
    style.countFormat
      ? v.toLocaleString('en-US')
      : chartNumber(
          v,
          chart,
          chart.percentDigits === undefined && style.decimals <= 4 ? style.decimals : undefined,
        );
  return (
    <g
      data-chart={chart.kind}
      fontFamily={font}
      transform={`translate(${area.x} ${area.y})`}
      fill={'#' + colors.muted}
    >
      {ticks.map(({ at, label }, i) => {
        const x = left + at * w,
          y = yEnd - at * h;
        return (
          <g key={i} fontSize={11}>
            <line
              x1={horizontal ? x : left}
              x2={horizontal ? x : xEnd}
              y1={horizontal ? top : y}
              y2={horizontal ? yEnd : y}
              stroke={style.grid || (at === 0 && style.min >= 0) ? '#' + colors.rule : 'none'}
              strokeWidth={0.65}
            />
            <text
              x={horizontal ? x : left - 7}
              y={horizontal ? top - 9 : y + 4}
              textAnchor={horizontal ? 'middle' : 'end'}
              {...fitted(label, 11, horizontal ? w / ticks.length - 4 : left - 8)}
            >
              {label}
            </text>
          </g>
        );
      })}
      {labels.map((s, i) => {
        const x = horizontal ? left - 8 : center(i),
          y = horizontal ? center(i) + 3 : yEnd + 16;
        const tilt = crowded && !horizontal;
        const size = horizontal ? Math.min(labelSize, slot * 0.82) : labelSize;
        const budget = horizontal
          ? left - 12 - (style.min < 0 && sparse ? 52 : 0)
          : tilt
            ? Math.min(112, left / 0.82 + slot / 2 - 4)
            : slot - 4;
        return (
          <text
            key={i}
            fontSize={size}
            x={x}
            y={y}
            textAnchor={horizontal || tilt ? 'end' : 'middle'}
            transform={tilt ? `rotate(-35 ${x} ${y})` : undefined}
            {...fitted(s, size, budget)}
          >
            {s}
          </text>
        );
      })}
      {series.map(({ name, values }, s) => {
        const ink = '#' + colors.series[s];
        const legend =
          (area.w - total * factor) / 2 +
          swatches.slice(0, s).reduce((sum, x) => sum + x, 0) * factor;
        return (
          <g key={s} fill={ink}>
            {line && (
              <polyline
                stroke={ink}
                fill="none"
                strokeWidth={2.7}
                points={values.map((v, i) => center(i) + ',' + coord(v)).join(' ')}
              />
            )}
            {values.map((v, i) => {
              const k = center(i) + (s - (series.length - 1) / 2) * stride;
              const mark = coord(v),
                origin = Math.min(zero, mark),
                length = Math.abs(mark - zero);
              const value = number(v);
              return (
                <g key={i}>
                  <title>{labels[i] + ' · ' + name + ' · ' + value}</title>
                  {line ? (
                    <circle cx={center(i)} cy={mark} r={n > 16 ? 2.2 : 3.1} />
                  ) : (
                    <rect
                      x={horizontal ? origin : k - stride * 0.49}
                      y={horizontal ? k - stride * 0.49 : origin}
                      width={horizontal ? length : stride * 0.98}
                      height={horizontal ? stride * 0.98 : length}
                    />
                  )}
                  {sparse && (
                    <text
                      x={horizontal ? mark + (v < 0 ? -5 : 5) : k}
                      y={horizontal ? k + 4 : mark + (v < 0 && !line ? 14 : -6)}
                      fontSize={12}
                      textAnchor={horizontal ? (v < 0 ? 'end' : 'start') : 'middle'}
                      fill={'#' + colors.ink}
                      {...fitted(value, 12, horizontal ? 60 : stride - 3)}
                    >
                      {value}
                    </text>
                  )}
                </g>
              );
            })}
            <rect x={legend + 4} y={area.h - 16} width={9} height={9} />
            <text
              x={legend + 18}
              y={area.h - 7}
              fontSize={12}
              fill={'#' + colors.muted}
              {...fitted(name, 12, swatches[s] * factor - 22)}
            >
              {name}
            </text>
          </g>
        );
      })}
    </g>
  );
}
