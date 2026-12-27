import { expect, test } from 'bun:test';
import { createOffice } from '../packages/capabilities/src/office';
import { wordFigures } from '../packages/capabilities/src/word-figures';
import { numberedCaption, objectNumbers } from '../packages/contracts/src/numbered-objects';
import {
  figureIndex,
  leadingPicture,
  matchingFigures,
  type PaperObject,
} from '../apps/desktop/src/office/figure-index';
import { pictureParagraph } from '../apps/desktop/src/office/reader-pictures';
import { paperSlide } from '../apps/desktop/src/office/paper-slide';
import { processFile } from '../apps/desktop/src/office/engine';
import type { Piece } from '../apps/desktop/src/office/document';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const picture = async () => ({ extension: 'png', bytes: Buffer.from(png, 'base64') });
const name = 'chapter.docx';
const line = (text: string, sourceParagraph: number, story = 'body'): Piece => ({
  at: { kind: 'docx', story, paragraph: '' + sourceParagraph },
  sourceParagraph,
  key: story + sourceParagraph,
  label: '¶ ' + sourceParagraph,
  text,
});

test('figure and table links keep appendix, full-width and bilingual numbers apart from neighboring words and units', () => {
  const sample = '见图５－１、Fig. 5.1 与 表 5-1，表 A-1 和 Table A.1，另见图二、图 1‑12。';
  const markers = [...objectNumbers(sample)];
  expect(markers.map((m) => m.key)).toEqual([
    'figure-5-1',
    'figure-5-1',
    'table-5-1',
    'table-A-1',
    'table-A-1',
    'figure-二',
    'figure-1-12',
  ]);
  for (const m of markers) expect(sample.slice(m.index, m.index + m.label.length)).toBe(m.label);
  expect([
    ...objectNumbers(
      '列表 1 课表二 地图 1 试图一个 stable 2 figure 3a 表 123456 日表一一配对 两张表一致',
    ),
  ]).toHaveLength(0);
  expect(numberedCaption('图 2-1 的纵轴为人次。', 'figure')).toBeUndefined();
  expect(numberedCaption('Table 2 shows the raw counts.', 'table')).toBeUndefined();
  expect(numberedCaption('表 2：日期范围', 'table')?.title).toBe('日期范围');
  expect(numberedCaption('表 2：日期范围', 'figure')).toBeUndefined();
});

test('numbered links are anchored to the neighboring object, not a repeated string or a generated contents line', () => {
  const items = [
    { ...line('图 5-1', 1), contents: {} },
    line('图5-1 和表 5-1 可对照，再看图５－１。', 2),
    line('\ufffc', 3),
    line('图 5-1　均值变化', 4),
    line('表 5-1　各时段', 5),
    line('参见图 9-1', 6, 'body:t0:r0c0'),
    line('见图 6-1', 7),
    line('\ufffc', 8),
    line('图 5-1　另一标题', 9),
    line('\ufffc', 10),
    line('图 8-1　段落锚点有间隙', 12),
  ];
  const { links, partial } = figureIndex(items);
  expect(partial).toBe(false);
  expect(
    links.map((r) => [r.key, r.objects.map((o) => o.target), r.uses.map((p) => p.sourceParagraph)]),
  ).toEqual([
    ['figure-5-1', [3, 8], [2]],
    ['table-5-1', [6], [2]],
    ['figure-6-1', [], [7]],
    ['figure-8-1', [], [12]],
  ]);
  expect(matchingFigures(links, 'Fig. 5.1').map((g) => g.key)).toEqual(['figure-5-1']);
  expect(matchingFigures(links, '表５－１ 各时段').map((g) => g.key)).toEqual(['table-5-1']);
  expect(matchingFigures(links, '另一标题')).toEqual([links[0]]);
  expect(matchingFigures(links, '可对照')).toHaveLength(2);
  expect(figureIndex([line('图 2，'.repeat(6002), 1)]).partial).toBe(true);
});

test('an image stays with a caption and its own explanation only', () => {
  const items = [
    line('\ufffc', 1),
    line('图 5-1　时段', 2),
    line('图5.1 中的一条线改变了。', 3),
    line('如图5.1。', 4),
  ];
  expect(leadingPicture(items, items[1])).toBe('1');
  expect(leadingPicture(items, items[2])).toBe('1');
  expect(leadingPicture(items, items[3])).toBeUndefined();
  expect(leadingPicture(items, line('另见表 5-1。', 3))).toBeUndefined();
  expect(leadingPicture(items, line('如图5-1', 3, 'body:t1:r0c0'))).toBeUndefined();
  expect(leadingPicture(items, { ...items[1], contents: {} })).toBeUndefined();
  expect(leadingPicture([line('普通文字', 1), ...items.slice(1)], items[2])).toBeUndefined();
});

test('a generated DOCX links actual source paragraphs. Direct export requires the exact verified object', async () => {
  const rows = [
    ['Hour', 'Trips'],
    ['17', '14,208'],
    ['18', '14,038'],
  ];
  const bytes = await createOffice(
    {
      format: 'docx',
      title: 'Review',
      blocks: [
        { kind: 'paragraph', text: 'See Table 2 and Fig. 2.' },
        { kind: 'table', caption: 'Table 2　Eight months', rows },
        { kind: 'image', imageAssetId: 'first', alt: 'test', caption: 'Figure 1　Unrelated' },
        { kind: 'image', imageAssetId: 'second', alt: 'test', caption: 'Figure 2　Peak hours' },
      ],
    },
    picture,
  );
  const file = { name, bytes };
  const { pieces } = await processFile(file);
  const { links } = figureIndex(pieces);
  const [table, figure] = ['table-2', 'figure-2'].map(
    (key) => links.find((link) => link.key === key)!.objects[0],
  );
  expect(table.title).toBe('Eight months');
  expect(figure.title).toBe('Peak hours');
  const choice = await paperSlide(file, table, processFile);
  expect(choice.table?.data).toEqual(rows);
  expect(choice.table?.source).toContain('Table 2');
  const original = wordFigures(bytes, { paragraph: figure.target });
  expect(original.items).toHaveLength(1);
  expect(original.items[0].paragraph).toBe(figure.target);
  expect(original.items[0].caption).toBe('Figure 2 Peak hours');
  expect(wordFigures(bytes, { paragraph: figure.target + 1 }).items).toHaveLength(0);
  expect(() => wordFigures(bytes, { paragraph: 0 })).toThrow();
  const ordinals = pieces.map(pictureParagraph).filter((n): n is number => n !== undefined);
  expect(ordinals).toHaveLength(2);
  expect(ordinals[1]).toBe(figure.target);
  const reading = wordFigures(bytes, { paragraphs: [figure.target - 1, figure.target] }, 3);
  expect(reading.items).toEqual(original.items);
  const both = wordFigures(bytes, { paragraphs: ordinals.toReversed() }, 3);
  expect(both.items.map((p) => p.paragraph)).toEqual(ordinals);
  expect(both.items.map((p) => p.position)).toEqual([0, 1]);
  for (const paragraphs of [[], [0], [-1], [2.5], [1, 2, 3, 4], [2, 2], [NaN]])
    expect(() => wordFigures(bytes, { paragraphs }, 3)).toThrow();
  expect(pictureParagraph(line('a\ufffc', 8))).toBeUndefined();
  expect(pictureParagraph(line('\ufffc', 8, 'header'))).toBeUndefined();
  expect(pictureParagraph({ ...line('\ufffc', 8), sourceParagraph: null })).toBeUndefined();
  const mismatched: PaperObject = {
    ...table,
    caption: { ...table.caption, text: 'Table 2. Other data' },
  };
  await expect(paperSlide(file, mismatched, processFile)).rejects.toThrow('could not be confirmed');
  await expect(
    paperSlide(file, figure, async () => ({
      pieces: [],
      figures: {
        image: {
          data: png,
          alt: 'test',
          type: 'png',
          width: 1,
          height: 1,
          origin: { paragraph: 1, caption: figure.caption.text },
        },
      },
    })),
  ).rejects.toThrow('could not be confirmed');
});
