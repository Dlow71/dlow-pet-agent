import type { WorksheetIndex } from './worksheet-check';
import { zipSync } from 'fflate';
import { parse, elements, serialized } from './office-xml';
import { validateChart, type SlideChart } from './chart-data';
import { presentationParts, presentationText, links } from './presentation-xml';
import { readOfficeArchive } from './office-archive';
import { spreadsheetBlocks } from './workbook';
import {
  fitPicture,
  pictureLoader,
  verifyPictures,
  type Picture,
  type PictureSource,
} from './office-images';
import { cellName } from '../../contracts/src/workbook';

export type PageContent = {
  title: string;
  takeaway?: string;
  bullets: string[];
  notes?: string;
  chart?: SlideChart;
  imageAssetId?: string;
  alt?: string;
};

const units = (s: string) =>
  Array.from(s).reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 1 : 0.54), 0);
const valid = (s: unknown, limit: number) =>
  typeof s === 'string' && s.length <= limit && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(s);
const ink = '112F39',
  teal = '006C65',
  muted = '4C646B',
  paper = 'F8FAF8',
  rule = 'CFDEDE';
const accent = '71DDC1';
const digits = (n: number) => String(n).padStart(2, '0');

export function slideFont(chinese: boolean) {
  if (!chinese) return 'Arial';
  return process.platform === 'darwin'
    ? 'Hiragino Sans GB'
    : process.platform === 'win32'
      ? 'Microsoft YaHei'
      : 'Noto Sans CJK SC';
}

export async function createPresentation(
  title: string,
  pages: PageContent[],
  source?: PictureSource,
) {
  const loadPicture = pictureLoader(source);
  const pictures = new Map<PageContent, Picture>();
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > 20)
    throw new Error('Use 1–20 slides');
  for (const page of pages) {
    if (
      !page ||
      !valid(page.title, 300) ||
      !page.title.trim() ||
      !Array.isArray(page.bullets) ||
      page.bullets.length > 10 ||
      page.bullets.some((p) => !valid(p, 2000) || !p.trim()) ||
      (page.takeaway !== undefined && !valid(page.takeaway, 150)) ||
      (page.notes !== undefined && !valid(page.notes, 6000))
    )
      throw new Error(
        'Use a slide title, up to 10 short points, an optional takeaway and optional speaker notes',
      );
    if (page.chart && page.imageAssetId !== undefined)
      throw new Error('Choose an image or a chart for each slide');
    if (page.chart || page.imageAssetId !== undefined) {
      if (page.chart) validateChart(page.chart);
      if (page.imageAssetId !== undefined)
        pictures.set(page, await loadPicture({ imageAssetId: page.imageAssetId, alt: page.alt }));
      if (page.bullets.length > 4 || page.bullets.reduce((n, s) => n + units(s), 0) > 235)
        throw new Error(
          'Put up to four concise points beside a chart or image. Move longer explanations into notes.',
        );
    }
  }
  const { default: PptxGenJS } = await import('pptxgenjs');
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  deck.author = 'Waven';
  deck.title = title;
  const chinese = pages.some((p) =>
    /[一-鿿]/u.test(p.title + p.bullets.join('') + (p.takeaway ?? '')),
  );
  const fontFace = slideFont(chinese);
  deck.theme = { headFontFace: fontFace, bodyFontFace: fontFace };
  for (const [i, page] of pages.entries()) {
    const slide = deck.addSlide();
    const { chart, bullets, takeaway } = page;
    const picture = pictures.get(page);
    const cover =
      !chart &&
      !picture &&
      ((i === 0 && bullets.length <= 4 && bullets.every((p) => units(p) <= 55)) || !bullets.length);
    const dark = cover;
    const bg = dark ? ink : paper,
      fg = dark ? 'FFFFFF' : ink,
      highlight = dark ? accent : teal;
    slide.background = { color: bg };
    const line = (x: number, y: number, w: number, h: number, color: string, width = 1) => {
      slide.addShape(deck.ShapeType.line, { x, y, w, h, line: { color, width } });
    };
    // Native text boxes keep titles, findings and evidence independently editable.
    const text = (
      s: string,
      x: number,
      y: number,
      w: number,
      h: number,
      size: number,
      color = fg,
      bold = false,
      align: 'left' | 'right' = 'left',
    ) => {
      const length = Math.max(1, units(s));
      const available = (points: number) => Math.max(1, Math.floor((w * 68) / points));
      let pt = size;
      while (pt > 13 && Math.ceil(length / available(pt)) * pt * 1.42 > h * 72) pt--;
      slide.addText(s, {
        x,
        y,
        w,
        h,
        fontFace,
        lang: chinese ? 'zh-CN' : 'en-US',
        fontSize: pt,
        bold,
        color,
        align,
        margin: 0,
        paraSpaceAfter: 0,
        fit: 'shrink',
        valign: 'middle',
        breakLine: false,
      });
    };
    const list = (x: number, y: number, w: number, h: number, size: number) => {
      if (!bullets.length) return;
      const weights = bullets.map((p) =>
        Math.max(1, Math.ceil((units(p) * size) / ((w - 0.55) * 66))),
      );
      const total = weights.reduce((a, b) => a + b, 0);
      let top = y;
      for (const [idx, p] of bullets.entries()) {
        const height = (h * weights[idx]) / total;
        if (idx) line(x, top, w, 0, dark ? '31535C' : rule, 0.65);
        text(digits(idx + 1), x, top, 0.45, height, 13, highlight, true);
        text(p, x + 0.57, top, w - 0.59, height, size);
        top += height;
      }
    };
    if (cover) {
      const width = bullets.length ? 6.36 : 11.5;
      text(page.title, 0.84, takeaway ? 1.34 : 1.53, width, takeaway ? 2.95 : 4.18, 40, fg, true);
      if (takeaway) text(takeaway, 0.87, 4.44, width, 1.56, 21, accent);
      if (bullets.length) {
        line(7.66, 1.44, 0, 4.6, '3D6266');
        list(8.12, 1.39, 4.43, 4.72, 18);
      }
      line(0.86, 0.81, 1.12, 0, accent, 4);
    } else {
      text(page.title, 0.76, 0.34, 11.75, 1.08, 32, ink, true);
      line(0.78, 1.56, 11.76, 0, rule);
      line(0.78, 1.56, 1.04, 0, teal, 3);
      if (chart || picture) {
        const side = !!(takeaway || bullets.length);
        if (picture) {
          const boxWidth = side ? 7.45 : 11.75;
          const size = fitPicture(picture, boxWidth, 4.88);
          const mime = picture.type === 'png' ? 'png' : 'jpeg';
          slide.addImage({
            data: 'data:image/' + mime + ';base64,' + picture.data.toString('base64'),
            x: 0.78 + (boxWidth - size.width) / 2,
            y: 1.8 + (4.88 - size.height) / 2,
            w: size.width,
            h: size.height,
            altText: page.alt ?? '',
            objectName: 'Figure ' + (i + 1),
          });
        } else if (chart) {
          const series = chart.series.map((s) => ({
            name: s.name,
            labels: [...chart.labels],
            values: [...s.values],
          }));
          const sparse = chart.labels.length * series.length <= 12;
          const lineChart = chart.kind === 'line';
          slide.addChart(lineChart ? deck.ChartType.line : deck.ChartType.bar, series, {
            x: 0.6,
            y: 1.94,
            w: side ? 7.65 : 12.08,
            h: 4.8,
            barDir: chart.kind === 'bar' ? 'bar' : 'col',
            barGrouping: 'clustered',
            barGapWidthPct: 72,
            lang: chinese ? 'zh-CN' : 'en-US',
            chartColors: ['007D76', 'D67937', '3563AA', '9E537E', '708936'],
            showLegend: series.length > 1,
            legendPos: 'b',
            legendColor: muted,
            legendFontFace: fontFace,
            legendFontSize: 12,
            catAxisLabelFontFace: fontFace,
            catAxisLabelFontSize: chart.labels.length > 10 ? 10 : 12,
            catAxisLabelColor: muted,
            catAxisLabelPos: 'low',
            catAxisLabelRotate: chart.labels.length > 8 && chart.kind !== 'bar' ? -35 : 0,
            valAxisLabelFontSize: 11,
            valAxisLabelFontFace: fontFace,
            valAxisLabelColor: muted,
            valAxisLineShow: false,
            valGridLine: { color: 'DCE5E5', size: 0.7 },
            valAxisLabelFormatCode: 'General',
            showValue: sparse,
            dataLabelFormatCode: 'General',
            dataLabelPosition: lineChart ? 't' : 'outEnd',
            dataLabelFontSize: 12,
            dataLabelFontFace: fontFace,
            dataLabelColor: ink,
            lineSize: 2.5,
            lineDataSymbol: 'circle',
            lineDataSymbolSize: 6,
            showTitle: false,
          });
        }
        if (side) {
          line(8.48, 2, 0, 4.42, rule);
          if (takeaway) text(takeaway, 8.86, 2, 3.62, bullets.length ? 1.65 : 4.4, 22, teal, true);
          list(8.86, takeaway ? 3.8 : 2, 3.66, takeaway ? 2.75 : 4.6, 16);
        }
      } else if (takeaway && bullets.length <= 4) {
        text(takeaway, 0.8, 1.95, 4.56, 4.68, 25, teal, true);
        line(5.78, 2.09, 0, 4.33, rule);
        list(6.22, 1.94, 6.18, 4.72, 19);
      } else if (bullets.length === 3 && bullets.every((p) => units(p) < 80)) {
        for (const [index, p] of bullets.entries()) {
          const x = 0.8 + index * 4.02;
          text(digits(index + 1), x, 2.18, 2, 0.66, 24, teal, true);
          line(x, 3.12, 3.51, 0, rule);
          text(p, x, 3.35, 3.58, 2.5, 21, ink);
        }
      } else {
        if (takeaway) text(takeaway, 0.8, 1.69, 11.5, 0.95, 20, teal, true);
        if (bullets.length > 5) {
          const split = Math.ceil(bullets.length / 2);
          bullets.forEach((p, j) => {
            const y = takeaway ? 2.76 : 1.86,
              h = (6.68 - y) / split;
            const x = j < split ? 0.81 : 6.89;
            text(digits(j + 1), x, y + (j % split) * h, 0.44, h, 13, teal, true);
            text(p, x + 0.55, y + (j % split) * h, 5.1, h, 17);
          });
        } else list(0.86, takeaway ? 2.8 : 1.91, 11.44, takeaway ? 3.89 : 4.76, 21);
      }
    }
    if (pages.length > 1) {
      const left = 0.82,
        total = 10.47;
      line(left, 7.02, total, 0, dark ? '33565D' : rule, 1);
      line(left, 7.02, (total * (i + 1)) / pages.length, 0, highlight, 1.8);
      text(
        digits(i + 1) + '  /  ' + digits(pages.length),
        11.36,
        6.87,
        1.12,
        0.29,
        11,
        dark ? 'A7C8C8' : muted,
        false,
        'right',
      );
    }
    if (page.notes) slide.addNotes(page.notes);
  }
  const generated = new Uint8Array(
    (await deck.write({ outputType: 'arraybuffer', compression: true })) as ArrayBuffer,
  );
  const bytes = await restoreGeneratedZeros(generated, pages);
  await verifyPresentation(bytes, pages, pictures);
  return bytes;
}

// PptxGenJS 4 writes an empty <v> for zero in some chart workbooks.
// Only repair empty numeric slots known to be zeros in this generation.
// Never fill gaps or modify workbooks in presentations opened by the user.
async function restoreGeneratedZeros(bytes: Uint8Array, pages: PageContent[]) {
  const zero = (page: PageContent) => page.chart?.series.some((s) => s.values.includes(0));
  if (!pages.some(zero)) return bytes;
  const parts = await readOfficeArchive(bytes);
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  let changed = false;
  for (const { path, slide } of presentationParts(parts, false)) {
    const page = pages[slide - 1];
    if (!page?.chart || !zero(page)) continue;
    const chart = [...links(parts, path, 'chart').values()];
    if (chart.length !== 1) continue;
    const data = [...links(parts, chart[0], 'package').values()];
    if (data.length !== 1) continue;
    const book = await readOfficeArchive(parts.get(data[0])!);
    const sheet = 'xl/worksheets/sheet1.xml';
    if (!book.has(sheet)) continue;
    const xml = parse(book.get(sheet)!);
    const zeros = new Set<string>();
    page.chart.series.forEach(({ values }, column) =>
      values.forEach((value, row) => {
        if (value === 0) zeros.add(cellName(row + 1, column + 1));
      }),
    );
    let fixed = false;
    for (const cell of elements(xml, ns, 'c')) {
      if (
        !zeros.has(cell.getAttribute('r') ?? '') ||
        cell.hasAttribute('t') ||
        elements(cell, ns, 'f').length
      )
        continue;
      const value = elements(cell, ns, 'v')[0];
      if (value && !value.textContent) {
        value.textContent = '0';
        fixed = true;
      }
    }
    if (fixed) {
      book.set(sheet, serialized(xml));
      parts.set(data[0], zipSync(Object.fromEntries(book), { level: 4 }));
      changed = true;
    }
  }
  return changed ? zipSync(Object.fromEntries(parts), { level: 4 }) : bytes;
}

// Verify the emitted OOXML, not the input object. Check both the cache the
// presentation displays and the embedded workbook that reopens for editing.
export async function verifyPresentation(
  bytes: Uint8Array,
  pages: PageContent[],
  pictures?: ReadonlyMap<PageContent, Picture>,
) {
  const parts = await readOfficeArchive(bytes);
  const ordered = presentationParts(parts, true);
  const blocks = [...presentationText(parts, true)];
  const fail = () => {
    throw new Error('Slide content or embedded chart failed verification');
  };
  const canon = (s: string) => s.replace(/\r\n?/g, '\n');
  if (ordered.length !== pages.length) fail();
  for (const [i, page] of pages.entries()) {
    if (page.imageAssetId) {
      const picture = pictures?.get(page);
      if (!picture) throw new Error('Missing image for presentation verification');
      verifyPictures(parts, ordered[i].path, [picture]);
    }
    const onPage = blocks.filter((b) => b.slide === i + 1);
    const text = onPage.flatMap((b) => ('text' in b && !b.kind ? [canon(b.text)] : []));
    if (
      ![page.title, page.takeaway, ...page.bullets].every(
        (s) =>
          !s ||
          canon(s)
            .split('\n')
            .every((p) => !p.trim() || text.includes(p)),
      )
    )
      fail();
    if (
      page.notes &&
      canon(onPage.flatMap((b) => (b.kind === 'speakerNote' ? [b.text] : [])).join('\n')) !==
        canon(page.notes)
    )
      fail();
    if (!page.chart) continue;
    const { kind, series, labels } = page.chart;
    const plotted = onPage.filter((b) => b.kind === 'chartSeries');
    if (
      plotted.length !== series.length ||
      plotted.some(
        (b, n) =>
          b.chart !== kind ||
          b.name !== series[n].name ||
          JSON.stringify(b.labels) !== JSON.stringify(labels) ||
          JSON.stringify(b.values) !== JSON.stringify(series[n].values),
      )
    )
      fail();
    const sheets = [...links(parts, plotted[0].part, 'package').values()];
    if (sheets.length !== 1) fail();
    const index: WorksheetIndex = new Map();
    const cells = spreadsheetBlocks(
      await readOfficeArchive(parts.get(sheets[0])!, false, index),
      index,
    );
    const data = new Map(cells.map((c) => [c.cell, c.value]));
    series.forEach(({ name, values }, column) => {
      if (data.get(cellName(0, column + 1)) !== name) fail();
      values.forEach((value, row) => {
        if (
          data.get(cellName(row + 1, 0)) !== labels[row] ||
          data.get(cellName(row + 1, column + 1)) !== value
        )
          fail();
      });
    });
  }
}
