import {
  AlignmentType,
  Document,
  Footer,
  HeadingLevel,
  ImageRun,
  LineRuleType,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableOfContents,
  Tab,
  TabStopType,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
  type IRunOptions,
} from 'docx';
import { readOfficeArchive } from './office-archive';
import {
  fitPicture,
  pictureLoader,
  verifyPictures,
  type Figure,
  type Picture,
  type PictureSource,
} from './office-images';
import { wordDesign, numericColumn } from './word-design';
import type { OfficeDesign } from '../../contracts/src/office-design';
import { wordIndex } from './word-structure';

type Row = (string | number | boolean)[];
export type WordBlock =
  | { kind: 'cover'; text: string; subtitle?: string; details?: string[] }
  | { kind: 'contents'; text: string; level?: 1 | 2 | 3; pageBreakBefore?: boolean }
  | { kind: 'equation'; text: string; caption?: string }
  | { kind: 'note'; text: string }
  | { kind: 'heading'; text: string; level?: 1 | 2 | 3; pageBreakBefore?: boolean }
  | { kind: 'paragraph' | 'reference' | 'lead' | 'subtitle'; text: string }
  | { kind: 'table'; rows: Row[]; caption?: string }
  | ({ kind: 'image'; caption?: string } & Figure);

const headings = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
const centered = AlignmentType.CENTER;
const usableWidth = 9026;

function widths(rows: Row[]) {
  const count = rows[0].length;
  const weights = rows[0].map((_, i) => {
    let max = 4;
    for (const row of rows) {
      const text = String(row[i]);
      const n = Array.from(text).reduce((sum, c) => sum + (c.charCodeAt(0) > 255 ? 2 : 1), 0);
      max = Math.max(max, Math.min(44, n));
    }
    return Math.sqrt(max);
  });
  const sum = weights.reduce((a, b) => a + b, 0);
  const sizes = weights.map((n) => Math.floor(usableWidth * (0.4 / count + (0.6 * n) / sum)));
  sizes[count - 1] += usableWidth - sizes.reduce((a, b) => a + b, 0);
  return sizes;
}

/** Native Word styles, captions, A4 pagination and repeated table headers.
 * Designed for a new draft. Existing templates use the separate XML editor. */
export async function createWord(
  title: string,
  content: WordBlock[] | { paragraphs: string[] },
  source?: PictureSource,
  design: OfficeDesign = 'academic',
) {
  const plain = !Array.isArray(content);
  if (plain && (!Array.isArray(content.paragraphs) || content.paragraphs.length > 200))
    throw new Error('Use at most 200 paragraphs, 10000 characters each');
  const blocks: WordBlock[] = plain
    ? content.paragraphs.map((text) => ({ kind: 'paragraph', text }))
    : content;
  if (!plain && (!blocks.length || blocks.length > 400))
    throw new Error('Provide 1–400 Word blocks');
  const toc = blocks.find((b) => b?.kind === 'contents');
  const titles = toc
    ? blocks.flatMap((b) =>
        b?.kind === 'heading' && (b.level ?? 1) <= (toc.level ?? 2) ? [b.text] : [],
      )
    : [];
  const type = wordDesign(design, titles.length);
  const { font: face, ink, palette, border, academic } = type;
  const images: Picture[] = [];
  const loadPicture = pictureLoader(source);
  const children: (Paragraph | Table | TableOfContents)[] = [];
  const front: Paragraph[] = [];
  let contents: { at: number; headings: string[] } | undefined;
  const expected: string[] = [];
  let characters = 0,
    cells = 0;
  function normalized(input: string, limit: number, empty = false) {
    if (
      typeof input !== 'string' ||
      (!empty && !input.trim()) ||
      input.length > limit ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\uFFFE\uFFFF\p{Cs}]/u.test(input) ||
      (characters += input.length) > (plain ? 2_000_300 : 1_000_000)
    )
      throw new Error('Use nonempty, valid Word text within the block limits');
    return input.replace(/\r\n?/g, '\n');
  }
  function runs(text: string, size = 24, bold = false, heading = false, color = ink) {
    if (text.trim()) expected.push(text);
    const options: IRunOptions = { font: face(heading), size, bold, color };
    return text
      .split('\n')
      .map((value, i) => new TextRun({ ...options, text: value, ...(i ? { break: 1 } : {}) }));
  }
  function numberedEquation(value: string, label: string) {
    if (/[\t\n]/.test(value + label)) throw new Error('Use one line for a numbered equation');
    expected.push('\t' + value + '\t' + label);
    const tab = () => new TextRun({ children: [new Tab()] });
    return [
      tab(),
      new TextRun({ font: face(), size: 25, color: ink, text: value }),
      tab(),
      new TextRun({ font: face(), color: ink, size: 23, text: label }),
    ];
  }
  function caption(input: string | undefined, before: boolean) {
    if (input === undefined) return;
    const text = normalized(input, 280);
    children.push(
      new Paragraph({
        style: 'Caption',
        alignment: centered,
        keepNext: before,
        keepLines: true,
        spacing: {
          before: before ? 200 : 90,
          after: before ? 110 : 160,
          line: 338,
          lineRule: LineRuleType.AT_LEAST,
        },
        children: runs(text, 21, false, false, palette.muted),
      }),
    );
  }
  const cover = blocks[0]?.kind === 'cover' ? blocks[0] : undefined;
  if (cover) {
    if (cover.details !== undefined && (!Array.isArray(cover.details) || cover.details.length > 6))
      throw new Error('Use up to six short cover lines');
    const alignment = type.title.paragraph.alignment;
    const line = (text: string, max: number) => {
      const s = normalized(text, max);
      if (/[\n\t]/.test(s)) throw new Error('Use one line for each cover field');
      return s;
    };
    front.push(
      new Paragraph({
        alignment,
        spacing: { before: 270, after: 80 },
        border: { bottom: { ...border(9), space: 15 } },
        children: runs(line(cover.text, 70), 25, true, true, academic ? ink : palette.accent),
      }),
      new Paragraph({
        heading: HeadingLevel.TITLE,
        alignment,
        spacing: {
          before: title.length > 48 ? 1550 : 2940,
          after: 215,
          line: 760,
          lineRule: LineRuleType.AT_LEAST,
        },
        children: runs(line(title, 100), title.length > 26 ? 42 : 47, true, true),
      }),
    );
    if (cover.subtitle !== undefined)
      front.push(
        new Paragraph({
          style: 'Subtitle',
          alignment,
          spacing: { after: 100, line: 430, lineRule: LineRuleType.AT_LEAST },
          children: runs(line(cover.subtitle, 100), 28, false, false, palette.muted),
        }),
      );
    for (const [i, s] of (cover.details ?? []).entries()) {
      front.push(
        new Paragraph({
          alignment,
          spacing: {
            before: i
              ? 0
              : title.length > 48 ||
                  cover.details!.length > 4 ||
                  cover.details!.some((x) => x.length > 34)
                ? 1380
                : 3230,
            after: 116,
            line: 360,
            lineRule: LineRuleType.AT_LEAST,
          },
          children: runs(line(s, 72), 23, false, false, ink),
        }),
      );
    }
    if (blocks.length === 1) throw new Error('Add content after the cover');
  } else
    children.push(
      new Paragraph({
        heading: HeadingLevel.TITLE,
        ...type.title.paragraph,
        spacing: {
          ...type.title.paragraph.spacing,
          after: blocks[0]?.kind === 'subtitle' ? 95 : 290,
        },
        children: runs(normalized(title, 300), type.title.run.size, true, true),
      }),
    );
  for (const block of cover ? blocks.slice(1) : blocks) {
    if (!block) throw new Error('Specify a Word block kind');
    if (block.kind === 'cover') throw new Error('Only the first Word block may be a cover');
    if (block.kind === 'contents') {
      const level = block.level ?? 2;
      if (contents || !Number.isInteger(level) || level < 1 || level > 3)
        throw new Error('Use one table of contents with levels 1–3');
      const headings = titles.map((text) => String(text).replace(/\r\n?/g, '\n'));
      if (!headings.length) throw new Error('A table of contents needs headings');
      const name = normalized(block.text, 80);
      children.push(
        new Paragraph({
          alignment: type.title.paragraph.alignment,
          keepNext: true,
          pageBreakBefore: !!children.length && !!block.pageBreakBefore,
          spacing: { after: 340, line: 505, lineRule: LineRuleType.AT_LEAST },
          children: runs(name, 33, true, true),
        }),
      );
      contents = { at: expected.length, headings };
      children.push(
        new TableOfContents(name, {
          headingStyleRange: '1-' + level,
          hyperlink: true,
          beginDirty: false,
        }),
      );
      continue;
    }
    if (block.kind === 'equation' || block.kind === 'note') {
      const equation = block.kind === 'equation';
      const value = normalized(block.text, equation ? 300 : 1200);
      const tag =
        equation && block.caption !== undefined ? normalized(block.caption, 28) : undefined;
      children.push(
        new Paragraph({
          alignment: equation && !tag ? centered : AlignmentType.LEFT,
          ...(tag
            ? {
                tabStops: [
                  { type: TabStopType.CENTER, position: Math.floor(usableWidth / 2) },
                  { type: TabStopType.RIGHT, position: usableWidth - 12 },
                ],
              }
            : {}),
          keepLines: true,
          spacing: {
            before: equation ? 95 : 80,
            after: equation ? 185 : 140,
            line: equation ? 418 : 340,
            lineRule: LineRuleType.AT_LEAST,
          },
          children: tag
            ? numberedEquation(value, tag)
            : runs(value, equation ? 25 : 21, false, false, equation ? ink : palette.muted),
        }),
      );
      continue;
    }
    if (block.kind === 'heading') {
      const n = block.level ?? 1;
      if (!Number.isInteger(n) || n < 1 || n > 3) throw new Error('Use heading levels 1–3');
      children.push(
        new Paragraph({
          heading: headings[n - 1],
          ...type.headings[n - 1].paragraph,
          ...(block.pageBreakBefore && children.length ? { pageBreakBefore: true } : {}),
          children: runs(
            normalized(block.text, 300),
            type.headings[n - 1].run.size,
            true,
            true,
            type.headings[n - 1].run.color,
          ),
        }),
      );
    } else if (block.kind === 'subtitle' || block.kind === 'lead') {
      const subtitle = block.kind === 'subtitle';
      children.push(
        new Paragraph({
          style: subtitle ? 'Subtitle' : 'Lead',
          keepLines: subtitle,
          keepNext: subtitle,
          widowControl: true,
          alignment: subtitle ? type.title.paragraph.alignment : AlignmentType.LEFT,
          spacing: {
            before: 0,
            after: subtitle ? 260 : 170,
            line: subtitle ? 385 : 430,
            lineRule: LineRuleType.AT_LEAST,
          },
          children: runs(
            normalized(block.text, subtitle ? 220 : 1400),
            subtitle ? 25 : 27,
            false,
            subtitle,
            subtitle ? palette.muted : ink,
          ),
        }),
      );
    } else if (block.kind === 'paragraph' || block.kind === 'reference') {
      const reference = block.kind === 'reference';
      const text = normalized(block.text, 10000, plain);
      const cjk = /[\u3400-\u9fff]/.test(text);
      children.push(
        new Paragraph({
          widowControl: true,
          alignment: reference || !cjk || !academic ? AlignmentType.LEFT : AlignmentType.BOTH,
          ...(reference
            ? { style: 'Bibliography', indent: { left: 460, hanging: 460 } }
            : cjk && academic
              ? { indent: { firstLine: 480 } }
              : {}),
          spacing: {
            after: reference ? 75 : academic && cjk ? 90 : 145,
            line: reference ? 338 : design === 'brief' ? 363 : 392,
            lineRule: LineRuleType.AT_LEAST,
          },
          children: runs(text, reference ? 21 : type.body),
        }),
      );
    } else if (block.kind === 'table') {
      const { rows } = block;
      if (
        !Array.isArray(rows) ||
        rows.length < 2 ||
        rows.length > 200 ||
        !Array.isArray(rows[0]) ||
        rows[0].length < 1 ||
        rows[0].length > 10 ||
        rows.some((r) => !Array.isArray(r) || r.length !== rows[0].length) ||
        (cells += rows.length * rows[0].length) > 2500
      )
        throw new Error(
          'Word tables need a header and data of equal width, up to 200 rows, 10 columns, 2500 cells total',
        );
      const clean = rows.map((r, i) =>
        r.map((v) => {
          if (
            typeof v !== 'string' &&
            typeof v !== 'boolean' &&
            !(typeof v === 'number' && Number.isFinite(v))
          )
            throw new Error('Use plain table data');
          return normalized(String(v), 800, i > 0);
        }),
      );
      caption(block.caption, true);
      const sizes = widths(clean);
      const pad = clean.length >= 14 ? 49 : clean.length >= 7 ? 65 : 78;
      const numeric = clean[0].map((_, col) =>
        numericColumn(clean.slice(1).map((row) => row[col])),
      );
      children.push(
        new Table({
          width: { size: usableWidth, type: WidthType.DXA },
          columnWidths: sizes,
          layout: TableLayoutType.FIXED,
          borders: {
            top: border(9),
            bottom: border(9),
            left: border(0),
            right: border(0),
            insideHorizontal: border(0),
            insideVertical: border(0),
          },
          margins: { top: pad, bottom: pad, left: 95, right: 95 },
          rows: clean.map(
            (row, i) =>
              new TableRow({
                ...(i === 0 ? { tableHeader: true } : {}),
                cantSplit: row.every((s) => s.length < 100),
                children: row.map(
                  (text, j) =>
                    new TableCell({
                      width: { size: sizes[j], type: WidthType.DXA },
                      ...(i === 0
                        ? {
                            borders: { bottom: border(5) },
                            ...(!academic ? { shading: { fill: palette.tint } } : {}),
                          }
                        : {}),
                      children: [
                        new Paragraph({
                          alignment: numeric[j] ? AlignmentType.RIGHT : AlignmentType.LEFT,
                          keepNext: i === 0,
                          spacing: {
                            after: 0,
                            before: 0,
                            line: 312,
                            lineRule: LineRuleType.AT_LEAST,
                          },
                          children: runs(
                            text,
                            21,
                            !i,
                            !i && !type.journal,
                            i === 0 && !academic ? palette.accent : ink,
                          ),
                        }),
                      ],
                    }),
                ),
              }),
          ),
        }),
      );
    } else if (block.kind === 'image') {
      const picture = await loadPicture(block);
      images.push(picture);
      const { width, height } = fitPicture(picture, 550, 545);
      children.push(
        new Paragraph({
          alignment: centered,
          spacing: { before: 160, after: 90 },
          keepNext: !!block.caption,
          children: [
            new ImageRun({
              type: picture.type,
              data: picture.data,
              transformation: {
                width: Math.max(1, Math.round(width)),
                height: Math.max(1, Math.round(height)),
              },
              altText: {
                name: 'Figure ' + images.length,
                description: block.alt ?? block.caption ?? '',
              },
            }),
          ],
        }),
      );
      caption(block.caption, false);
    } else
      throw new Error(
        'Use cover, contents, subtitle, lead, heading, paragraph, note, equation, table, image or reference blocks',
      );
  }
  const paper = {
    size: { width: 11906, height: 16838 },
    margin: { top: 1440, bottom: 1440, left: 1440, right: 1440, header: 680, footer: 680 },
  };
  const file = new Document({
    ...(contents
      ? { pageNumbers: (await import('docx/layout')).estimatePageNumbersWith({ guess: true }) }
      : {}),
    creator: 'Waven',
    title,
    styles: type.styles,
    sections: [
      ...(front.length ? [{ properties: { page: paper }, children: front }] : []),
      {
        properties: { page: paper },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: academic ? centered : AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    font: face(),
                    size: 20,
                    color: palette.muted,
                  }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });
  const bytes = await Packer.toBuffer(file);
  const parts = await readOfficeArchive(bytes);
  const text = wordIndex(parts, false).blocks.filter(
    (b) => b.part === 'word/document.xml' && b.text,
  );
  if (contents) {
    const entries = text.splice(contents.at, contents.headings.length);
    if (
      entries.length !== contents.headings.length ||
      entries.some(({ text }, i) => {
        if (typeof text !== 'string') return true;
        const tab = text.lastIndexOf('\t');
        return (
          !text ||
          tab < 0 ||
          text.slice(0, tab) !== contents!.headings[i] ||
          !/^\d+$/.test(text.slice(tab + 1))
        );
      })
    )
      throw new Error('Word contents failed verification');
  }
  if (text.length !== expected.length || text.some((block, i) => block.text !== expected[i]))
    throw new Error('Word text failed verification');
  if (images.length) verifyPictures(parts, 'word/document.xml', images);
  return bytes;
}
