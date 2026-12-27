import type { WorksheetIndex } from './worksheet-check';
import { zipSync } from 'fflate';
import { parse, elements, serialized } from './office-xml';
import { validateChart, type SlideChart } from './chart-data';
import { DRAWING, presentationParts, presentationText, links } from './presentation-xml';
import { readOfficeArchive } from './office-archive';
import { spreadsheetBlocks } from './workbook';
import { pictureLoader, verifyPictures, type Picture, type PictureSource } from './office-images';
import { cellName } from '../../contracts/src/workbook';

import { drawPage } from './presentation-drawing';
import { hasHan, officeFont } from './office-fonts';
import { officeDesign, type OfficeDesign } from '../../contracts/src/office-design';
import type { SlideCopy } from '../../contracts/src/slide-layout';
import { validSlideTable, type SlideTable } from '../../contracts/src/slide-table';
import { ems } from '../../contracts/src/slide-type';

export type PageContent = SlideCopy & {
  notes?: string;
  chart?: SlideChart;
  table?: SlideTable;
  imageAssetId?: string;
  alt?: string;
};
const valid = (s: unknown, limit: number) =>
  typeof s === 'string' &&
  s.length <= limit &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\uFFFE\uFFFF\p{Cs}]/u.test(s);

export async function createPresentation(
  title: string,
  pages: PageContent[],
  source?: PictureSource,
  design: OfficeDesign = 'academic',
) {
  officeDesign(design);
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
      (page.caption !== undefined && !valid(page.caption, 220)) ||
      (page.notes !== undefined && !valid(page.notes, 6000))
    )
      throw new Error(
        'Use a slide title, up to 10 short points, an optional takeaway and optional speaker notes',
      );
    if (page.table !== undefined) {
      if (
        !validSlideTable(page.table) ||
        page.chart !== undefined ||
        page.imageAssetId !== undefined ||
        page.measures !== undefined ||
        page.bullets.length ||
        (page.layout !== undefined && page.layout !== 'auto')
      )
        throw new Error(
          'Use a single header-first table of 2–8 rows by 2–6 columns with short cells, auto layout and empty bullets. Count highlighted data rows from 1.',
        );
    }
    if (page.measures !== undefined) {
      if (
        !Array.isArray(page.measures) ||
        page.measures.length < 2 ||
        page.measures.length > 3 ||
        page.measures.some(
          (m) =>
            !m ||
            !valid(m.label, 80) ||
            !m.label.trim() ||
            !valid(m.value, 40) ||
            !m.value.trim() ||
            /[\t\n\r]/.test(m.value) ||
            (m.detail !== undefined && !valid(m.detail, 120)),
        ) ||
        page.chart ||
        page.imageAssetId !== undefined ||
        page.bullets.length ||
        (page.layout !== undefined && page.layout !== 'auto')
      )
        throw new Error(
          'Use two or three labelled measures with short values, automatic layout, empty bullets and no chart or image.',
        );
    }
    if (page.chart && page.imageAssetId !== undefined)
      throw new Error('Choose an image or a chart for each slide');
    if (page.chart || page.imageAssetId !== undefined) {
      if (page.chart) validateChart(page.chart);
      if (page.imageAssetId !== undefined)
        pictures.set(page, await loadPicture({ imageAssetId: page.imageAssetId, alt: page.alt }));
      if (page.bullets.length > 4 || page.bullets.reduce((n, s) => n + ems(s), 0) > 235)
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
    hasHan(
      [
        p.title,
        ...p.bullets,
        p.takeaway,
        p.caption,
        ...(p.measures ?? []).flatMap((m) => [m.label, m.value, m.detail]),
        ...(p.table?.rows.flat() ?? []),
        ...(p.chart?.labels ?? []),
        ...(p.chart?.series.map((s) => s.name) ?? []),
      ].join(''),
    ),
  );
  deck.theme = {
    headFontFace: officeFont(chinese, design === 'journal'),
    bodyFontFace: officeFont(chinese),
  };
  for (const [i, page] of pages.entries())
    drawPage(deck, page, pictures.get(page), design, i, pages.length, chinese);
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
      ![
        page.title,
        page.takeaway,
        ...page.bullets,
        page.caption,
        ...(page.measures ?? []).flatMap((m) => [m.label, m.value, m.detail]),
      ].every(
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
    if (page.table) {
      const tables = elements(parse(parts.get(ordered[i].path)!), DRAWING, 'tbl');
      if (tables.length !== 1) fail();
      const rows = elements(tables[0], DRAWING, 'tr').map((tr) =>
        elements(tr, DRAWING, 'tc').map((tc) =>
          elements(tc, DRAWING, 't')
            .map((t) => t.textContent)
            .join(''),
        ),
      );
      if (JSON.stringify(rows) !== JSON.stringify(page.table.rows.map((row) => row.map(String))))
        fail();
    }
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
