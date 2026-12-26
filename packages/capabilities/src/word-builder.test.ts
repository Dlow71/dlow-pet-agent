import { expect, test } from 'bun:test';
import { Document, FootnoteReferenceRun, Paragraph, Packer, TextRun } from 'docx';
import { zipSync } from 'fflate';
import {
  createOffice,
  editOffice,
  readOffice,
  readOfficeArchive,
  type ReviewCache,
} from './office';
import type { WordBlock } from './word-builder';
import { verifyPictures } from './office-images';
import { elements, parse } from './office-xml';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const source = async (id: string) => {
  expect(id).toBe('sample-image');
  return { extension: 'png', bytes: png };
};
const title = '社区图书馆与到访变化';
const blocks: WordBlock[] = [
  { kind: 'heading', text: '摘要' },
  { kind: 'paragraph', text: '试点分馆延长开放时间。📚\n第二行 <A> & B' },
  { kind: 'heading', level: 2, text: '1.1 研究方法' },
  {
    kind: 'table',
    caption: '表 1 分组比较',
    rows: [
      ['分组', '前期', '后期'],
      ['试点', 0, 7200],
      ['对照', 5400, 5700],
    ],
  },
  { kind: 'image', imageAssetId: 'sample-image', caption: '图 1 实验过程', alt: '仪器示意图' },
  { kind: 'heading', text: '参考文献', pageBreakBefore: true },
  { kind: 'reference', text: '[1] Example. Test only.' },
];
const word = { format: 'docx' as const, title, blocks };
test('native Word structure, independent outline paging, figure bytes and exact table updates survive readback', async () => {
  const bytes = await createOffice(word, source);
  const cache: ReviewCache = {};
  const outline = await readOffice(bytes, 0, cache, { outline: true });
  expect((outline.blocks as any[]).map((x) => [x.text, x.level])).toEqual([
    [title, undefined],
    ['摘要', 1],
    ['1.1 研究方法', 2],
    ['参考文献', 1],
  ]);
  const all = (await readOffice(bytes, 0, cache)).blocks as any[];
  expect(all.find((b) => b.figures)?.figures).toEqual(['仪器示意图']);
  expect(all.filter((b) => b.kind === 'caption').map((b) => b.text)).toEqual([
    '表 1 分组比较',
    '图 1 实验过程',
  ]);
  const cell = all.find((b) => b.text === '7200');
  expect(cell).toMatchObject({ table: 1, row: 2, column: 3 });
  expect(all.find((b) => b.row === 2 && b.column === 2).text).toBe('0');
  expect(all.find((b) => b.text?.includes('📚')).text).toBe(
    '试点分馆延长开放时间。📚\n第二行 <A> & B',
  );
  const result = await editOffice(bytes, {
    replacements: [{ part: cell.part, paragraph: cell.paragraph, find: '7200', replace: '7400' }],
  });
  const check = await readOffice(result.bytes, 0, cache, { query: '7400' });
  expect(check.blocks).toEqual([{ ...cell, text: '7400' }]);
  const parts = await readOfficeArchive(result.bytes);
  const main = parse(parts.get('word/document.xml')!);
  expect(elements(main, '*', 'tblHeader')).toHaveLength(1);
  expect(elements(main, '*', 'pageBreakBefore')).toHaveLength(1);
  expect(elements(main, '*', 'pgSz')[0].getAttribute('w:w')).toBe('11906');
  expect(
    elements(parse(parts.get('word/footer1.xml')!), '*', 'instrText')[0].textContent,
  ).toContain('PAGE');
  const picture = { type: 'png' as const, data: png, width: 1, height: 1 };
  verifyPictures(parts, 'word/document.xml', [picture]);
  parts.set(
    [...parts.keys()].find((k) => k.startsWith('word/media/'))!,
    Buffer.from('wrong'),
  );
  expect(() => verifyPictures(parts, 'word/document.xml', [picture])).toThrow('picture');
});

test('custom heading styles, explicit body levels and opt-in footnote text use original Word paragraph offsets', async () => {
  const bytes = await Packer.toBuffer(
    new Document({
      styles: { paragraphStyles: [{ id: 'Chapter', name: '第一级', basedOn: 'Heading1' }] },
      footnotes: { 7: { children: [new Paragraph('Private citation 演示')] } },
      sections: [
        {
          children: [
            new Paragraph({ text: 'Methods', style: 'Chapter' }),
            new Paragraph({ text: 'Not a chapter', style: 'Chapter', outlineLevel: 9 }),
            new Paragraph({ children: [new TextRun('Study'), new FootnoteReferenceRun(7)] }),
          ],
        },
      ],
    }),
  );
  const cache: ReviewCache = {};
  const outline = await readOffice(bytes, 0, cache, { outline: true });
  expect(outline.blocks).toEqual([
    { part: 'word/document.xml', paragraph: 0, text: 'Methods', kind: 'heading', level: 1 },
  ]);
  expect(JSON.stringify(await readOffice(bytes, 0, cache))).not.toContain('Private citation');
  const notes = (await readOffice(bytes, 0, cache, { includeNotes: true })).blocks as any[];
  expect(notes.find((b) => b.text === 'Study').references).toEqual([{ kind: 'footnote', id: '7' }]);
  expect(notes.find((b) => b.kind === 'footnote')).toMatchObject({
    noteId: '7',
    text: 'Private citation 演示',
  });
  expect(JSON.stringify(await readOffice(bytes, 0, cache))).not.toContain('Private citation');
  const parts = await readOfficeArchive(bytes);
  parts.set(
    'word/styles.xml',
    Buffer.from(
      Buffer.from(parts.get('word/styles.xml')!)
        .toString()
        .replace('w:val="Heading1"', 'w:val="Chapter"'),
    ),
  );
  expect(
    (await readOffice(zipSync(Object.fromEntries(parts)), 0, cache, { outline: true })).blocks,
  ).toEqual([]);
});

test('a generated presentation also preserves the requested original image and speaker notes', async () => {
  const bytes = await createOffice(
    {
      format: 'pptx',
      title,
      slides: [
        { title, bullets: ['证据'], imageAssetId: 'sample-image', alt: '小图', notes: '来源 1' },
        { title: '数据', bullets: [] },
      ],
    },
    source,
  );
  const parts = await readOfficeArchive(bytes);
  verifyPictures(parts, 'ppt/slides/slide1.xml', [{ type: 'png', data: png, width: 1, height: 1 }]);
  expect(Buffer.from(parts.get('ppt/slides/slide1.xml')!).toString()).toContain('小图');
  expect(JSON.stringify(await readOffice(bytes))).not.toContain('来源 1');
});

test('inconsistent tables, incorrect image types and unavailable pictures have no generated fallback', async () => {
  await expect(createOffice(word)).rejects.toThrow('PNG');
  await expect(createOffice(word, async () => ({ extension: 'jpg', bytes: png }))).rejects.toThrow(
    'PNG',
  );
  await expect(
    createOffice(word, async () => ({ extension: 'png', bytes: png.subarray(0, 36) })),
  ).rejects.toThrow('PNG');
  await expect(createOffice({ ...word, paragraphs: ['X'] }, source)).rejects.toThrow('either');
  await expect(
    createOffice({ ...word, blocks: [{ kind: 'table', rows: [['A', 'B'], ['missing']] }] }),
  ).rejects.toThrow('equal');
  await expect(
    createOffice({ ...word, blocks: [{ kind: 'paragraph', text: 'A\u0000B' }] }),
  ).rejects.toThrow('valid Word');
  await expect(
    createOffice(
      {
        format: 'pptx',
        title,
        slides: [
          {
            title,
            bullets: [],
            imageAssetId: 'sample-image',
            chart: {
              kind: 'bar',
              labels: ['A', 'B'],
              series: [{ name: 'Visits', values: [1, 2] }],
            },
          },
        ],
      },
      source,
    ),
  ).rejects.toThrow('image or a chart');
});
