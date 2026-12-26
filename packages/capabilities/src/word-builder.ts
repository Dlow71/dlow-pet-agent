import {
  AlignmentType,
  BorderStyle,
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
import { wordIndex } from './word-structure';

type Row = (string | number | boolean)[];
export type WordBlock =
  | { kind: 'heading'; text: string; level?: 1 | 2 | 3; pageBreakBefore?: boolean }
  | { kind: 'paragraph' | 'reference'; text: string }
  | { kind: 'table'; rows: Row[]; caption?: string }
  | ({ kind: 'image'; caption?: string } & Figure);

// Use the local family name on Mac. Writer otherwise substitutes a
// decorative font for "Songti SC" on some installations. Explicit minimum
// line heights use twips rather than a multiple of each fallback font.
const face = (heading = false) => ({
  ascii: heading ? 'Arial' : 'Times New Roman',
  hAnsi: heading ? 'Arial' : 'Times New Roman',
  eastAsia:
    process.platform === 'darwin'
      ? heading
        ? 'Hiragino Sans GB'
        : '宋体-简'
      : process.platform === 'win32'
        ? heading
          ? 'Microsoft YaHei'
          : 'SimSun'
        : heading
          ? 'Noto Sans CJK SC'
          : 'Noto Serif CJK SC',
});
const border = (size: number) => ({
  style: size ? BorderStyle.SINGLE : BorderStyle.NONE,
  size,
  color: '203341',
});
const headings = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
const ink = '1A2C36';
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
export async function createWord(title: string, blocks: WordBlock[], source?: PictureSource) {
  if (!Array.isArray(blocks) || !blocks.length || blocks.length > 400)
    throw new Error('Provide 1–400 Word blocks');
  const images: Picture[] = [];
  const loadPicture = pictureLoader(source);
  const children: (Paragraph | Table)[] = [];
  const expected: string[] = [];
  let characters = 0,
    cells = 0;
  function normalized(input: string, limit: number, empty = false) {
    if (
      typeof input !== 'string' ||
      (!empty && !input.trim()) ||
      input.length > limit ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\uFFFE\uFFFF\p{Cs}]/u.test(input) ||
      (characters += input.length) > 1_000_000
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
        children: runs(text, 21, false, false, '334955'),
      }),
    );
  }
  children.push(
    new Paragraph({
      heading: HeadingLevel.TITLE,
      alignment: centered,
      keepNext: true,
      keepLines: true,
      spacing: { after: 360, line: 535, lineRule: LineRuleType.AT_LEAST },
      children: runs(normalized(title, 300), 36, true, true),
    }),
  );
  for (const block of blocks) {
    if (!block) throw new Error('Specify a Word block kind');
    if (block.kind === 'heading') {
      const n = block.level ?? 1;
      if (!Number.isInteger(n) || n < 1 || n > 3) throw new Error('Use heading levels 1–3');
      children.push(
        new Paragraph({
          heading: headings[n - 1],
          outlineLevel: n - 1,
          keepNext: true,
          keepLines: true,
          ...(block.pageBreakBefore ? { pageBreakBefore: true } : {}),
          spacing: {
            before: n === 1 ? 280 : 200,
            after: 130,
            line: 440,
            lineRule: LineRuleType.AT_LEAST,
          },
          children: runs(normalized(block.text, 300), [30, 27, 24][n - 1], true, true),
        }),
      );
    } else if (block.kind === 'paragraph' || block.kind === 'reference') {
      const reference = block.kind === 'reference';
      const text = normalized(block.text, 10000);
      const cjk = /[\u3400-\u9fff]/.test(text);
      children.push(
        new Paragraph({
          widowControl: true,
          alignment: reference ? AlignmentType.LEFT : AlignmentType.BOTH,
          ...(reference
            ? { style: 'Bibliography', indent: { left: 460, hanging: 460 } }
            : cjk
              ? { indent: { firstLine: 480 } }
              : {}),
          spacing: {
            after: reference ? 75 : cjk ? 110 : 140,
            line: reference ? 338 : 392,
            lineRule: LineRuleType.AT_LEAST,
          },
          children: runs(text, reference ? 21 : 24),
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
          margins: { top: 85, bottom: 85, left: 95, right: 95 },
          rows: clean.map(
            (row, i) =>
              new TableRow({
                ...(i === 0 ? { tableHeader: true } : {}),
                cantSplit: row.every((s) => s.length < 100),
                children: row.map(
                  (text, j) =>
                    new TableCell({
                      width: { size: sizes[j], type: WidthType.DXA },
                      ...(i === 0 ? { borders: { bottom: border(5) } } : {}),
                      children: [
                        new Paragraph({
                          alignment: j === 0 || text.length > 20 ? AlignmentType.LEFT : centered,
                          keepNext: i === 0,
                          spacing: {
                            after: 0,
                            before: 0,
                            line: 312,
                            lineRule: LineRuleType.AT_LEAST,
                          },
                          children: runs(text, 21, !i),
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
    } else throw new Error('Use heading, paragraph, table, image or reference blocks');
  }
  const file = new Document({
    creator: 'Waven',
    title,
    styles: {
      default: { document: { run: { font: face(), size: 24, color: ink } } },
      paragraphStyles: [
        { id: 'Caption', name: 'Caption', basedOn: 'Normal', next: 'Normal' },
        { id: 'Bibliography', name: 'Bibliography', basedOn: 'Normal', next: 'Bibliography' },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1440, bottom: 1440, left: 1440, right: 1440, header: 680, footer: 680 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: centered,
                children: [
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    font: face(),
                    size: 20,
                    color: '526774',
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
  if (text.length !== expected.length || text.some((block, i) => block.text !== expected[i]))
    throw new Error('Word text failed verification');
  if (images.length) verifyPictures(parts, 'word/document.xml', images);
  return bytes;
}
