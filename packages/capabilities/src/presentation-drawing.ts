import type PptxGenJS from 'pptxgenjs';
import { designSpecs, type OfficeDesign } from '../../contracts/src/office-design';
import type { SlideTableBlock } from '../../contracts/src/slide-table';
import { composeSlide } from '../../contracts/src/slide-layout';
import { type Rect } from '../../contracts/src/slide-type';
import type { PageContent } from './presentation-builder';
import { fitPicture, type Picture } from './office-images';
import { hasHan, officeFont } from './office-fonts';
import { chartStyle, percentFormat, type SlideChart } from '../../contracts/src/slide-chart';

const position = ({ x, y, w, h }: Rect) => ({ x: x / 72, y: y / 72, w: w / 72, h: h / 72 });
function drawChart(
  deck: PptxGenJS,
  slide: PptxGenJS.Slide,
  area: Rect,
  chart: SlideChart,
  design: OfficeDesign,
  chinese: boolean,
) {
  const palette = designSpecs[design];
  const font = officeFont(chinese);
  const series = chart.series.map((s) => ({
    name: s.name,
    labels: [...chart.labels],
    values: [...s.values],
  }));
  const {
    n,
    line,
    horizontal,
    values,
    countFormat,
    major,
    baseline,
    sparse,
    dataFormat,
    labelSize,
    tickDigits,
    grid,
    ceiling,
    crowded,
  } = chartStyle(chart, area.w);
  slide.addChart(line ? deck.ChartType.line : deck.ChartType.bar, series, {
    ...position(area),
    lang: chinese ? 'zh-CN' : 'en-US',
    barDir: horizontal ? 'bar' : 'col',
    // OOXML plots the first horizontal category at the bottom by default.
    // Keep spreadsheet order from top to bottom. PptxGenJS 4 serializes both
    // orientations but its type definition only declares the default.
    ...(horizontal
      ? {
          catAxisOrientation: 'maxMin' as PptxGenJS.IChartOpts['catAxisOrientation'],
          catAxisCrossesAt: 'max' as PptxGenJS.IChartOpts['catAxisCrossesAt'],
        }
      : {}),
    barGrouping: 'clustered',
    barGapWidthPct: n <= 4 ? 100 : 60,
    // PptxGenJS cycles point colors on a single column series. A lone
    // measure has one meaning across all categories, including its key.
    chartColors: palette.series.slice(0, series.length),
    showLegend: true,
    legendPos: 'b',
    legendColor: palette.muted,
    legendFontFace: font,
    legendFontSize: 12,
    catAxisLabelFontFace: font,
    catAxisLabelFontSize: labelSize,
    catAxisLabelColor: palette.muted,
    catAxisLabelPos: 'low',
    catAxisLabelRotate: crowded ? -35 : 0,
    catAxisMajorTickMark: 'none',
    valAxisMajorTickMark: 'none',
    catAxisLineColor: palette.rule,
    catAxisLineSize: 0.8,
    valAxisLabelFontSize: 11,
    valAxisLabelFontFace: font,
    valAxisLabelColor: palette.muted,
    valAxisLineShow: false,
    valGridLine: grid ? { color: palette.rule, size: 0.45 } : { style: 'none' },
    ...(ceiling && Number.isFinite(ceiling) ? { valAxisMaxVal: ceiling } : {}),
    ...(baseline ? { valAxisMinVal: 0, ...(major ? { valAxisMajorUnit: major } : {}) } : {}),
    ...(!line && Math.max(...values) <= 0 && Math.min(...values) < 0 ? { valAxisMaxVal: 0 } : {}),
    valAxisLabelFormatCode:
      tickDigits !== undefined
        ? percentFormat(tickDigits)
        : countFormat && major && major >= 1
          ? '#,##0'
          : 'General',
    showValue: sparse,
    dataLabelFormatCode: dataFormat,
    dataLabelPosition: line ? 't' : 'outEnd',
    dataLabelFontSize: 12,
    dataLabelFontFace: font,
    dataLabelColor: palette.ink,
    lineSize: 2.75,
    lineDataSymbol: 'circle',
    lineDataSymbolSize: n > 16 ? 4 : 6,
    showTitle: false,
  });
}

// Allocate for the longest cell in each column. Keep header and values
// together in a single native table with no invisible continuation slides.
function drawTable(
  slide: PptxGenJS.Slide,
  table: SlideTableBlock,
  chinese: boolean,
  index: number,
) {
  const cells = table.rows.map((row) =>
    row.cells.map((value, c): PptxGenJS.TableCell => ({
      text: value,
      options: {
        align: c ? 'center' : 'left',
        valign: 'middle',
        fontSize: row.size,
        bold: row.bold,
        color: row.color,
        fill: { color: row.fill },
        border: [
          { type: 'none' },
          { type: 'none' },
          { type: 'solid', color: row.rule, pt: 0.8 },
          { type: 'none' },
        ],
      },
    })),
  );
  slide.addTable(cells, {
    ...position(table),
    colW: table.widths.map((n) => n / 72),
    rowH: table.rowH / 72,
    autoPage: false,
    objectName: 'Table ' + (index + 1),
    fontFace: officeFont(chinese),
    lang: chinese ? 'zh-CN' : 'en-US',
    margin: [0, 0.12, 0, 0.12],
  });
}

export function drawPage(
  deck: PptxGenJS,
  page: PageContent,
  picture: Picture | undefined,
  design: OfficeDesign,
  index: number,
  total: number,
  chinese: boolean,
) {
  const plan = composeSlide(page, {
    design,
    index,
    total,
    imageRatio: picture ? picture.width / picture.height : undefined,
    chart: page.chart,
    table: page.table,
  });
  if (plan.issue) {
    const problem =
      plan.issue === 'table'
        ? 'Shorten the table headings or cells, remove columns or split the table.'
        : plan.issue === 'comparison'
          ? 'Comparison needs exactly two points.'
          : plan.issue === 'sequence'
            ? 'A sequence needs two to four points.'
            : plan.issue === 'media'
              ? 'Use automatic layout for a chart or picture.'
              : 'Too much text in ' +
                plan.issue +
                '. Shorten it, split the slide or move detail to speaker notes.';
    throw new Error('Slide ' + (index + 1) + '. ' + problem);
  }
  const slide = deck.addSlide();
  slide.background = { color: plan.paper };
  for (const el of plan.elements) {
    if (el.kind === 'rule') {
      slide.addShape(deck.ShapeType.line, {
        ...position(el),
        line: { color: el.color, width: el.stroke },
      });
    } else if (el.kind === 'text') {
      const cjk = hasHan(el.text);
      slide.addText(el.text, {
        ...position(el),
        fontFace: officeFont(cjk, el.serif),
        lang: cjk ? 'zh-CN' : 'en-US',
        fontSize: el.size,
        bold: el.bold,
        color: el.color,
        align: el.align,
        margin: 0,
        paraSpaceAfter: 0,
        paraSpaceBefore: 0,
        fit: 'shrink',
        valign: 'middle',
        breakLine: false,
        objectName: el.role + ' ' + (index + 1),
      });
    } else if (el.kind === 'table') drawTable(slide, el, chinese, index);
    else if (picture) {
      const { width, height } = fitPicture(picture, el.w, el.h);
      const mime = picture.type === 'png' ? 'png' : 'jpeg';
      slide.addImage({
        data: 'data:image/' + mime + ';base64,' + picture.data.toString('base64'),
        ...position({
          x: el.x + (el.w - width) / 2,
          y: el.y + (el.h - height) / 2,
          w: width,
          h: height,
        }),
        altText: page.alt ?? '',
        objectName: 'Figure ' + (index + 1),
      });
    } else if (page.chart) drawChart(deck, slide, el, page.chart, design, chinese);
  }
  if (page.notes) slide.addNotes(page.notes);
}
