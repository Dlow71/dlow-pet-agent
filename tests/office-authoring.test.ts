import { expect, test } from 'bun:test';
import { createOffice, editOffice, readOfficeArchive } from '../packages/capabilities/src/office';
import { wordIndex } from '../packages/capabilities/src/word-structure';
import { inspectSubmission } from '../packages/capabilities/src/word-checks';
import { inspectWord } from '../packages/capabilities/src/word-feedback';
import { wordFigures } from '../packages/capabilities/src/word-figures';
import { createRequire } from 'node:module';
const { zipSync } = createRequire(
  new URL('../packages/capabilities/package.json', import.meta.url),
)('fflate');
import { processFile } from '../apps/desktop/src/office/engine';
import { inspectThesis, heading, section } from '../apps/desktop/src/office/research';
import { wordParagraph, select } from '../apps/desktop/src/office/document';
import { rasterInfo } from '../apps/desktop/src/office/slide-images';
import { createDefense } from '../packages/capabilities/src/defense';
import { defenseAnswer, defensePlan } from '../packages/contracts/src/defense';
import { defensePictures } from '../packages/contracts/src/defense-pictures';

const text = (part?: Uint8Array) => new TextDecoder().decode(part);
const encode = (xml: string) => new TextEncoder().encode(xml);
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const picture = async () => ({ extension: 'png', bytes: Buffer.from(png, 'base64') });
const name = 'thesis.docx';
const body = 'word/document.xml';

test('thesis cover, field navigation, unnumbered title, equations, tables and real section text survive a tracked edit', async () => {
  const bytes = await createOffice({
    format: 'docx',
    title: '日界与峰值',
    blocks: [
      { kind: 'cover', text: '论文示例', subtitle: '两套分母', details: ['中文 / English'] },
      { kind: 'contents', text: '目　录' },
      { kind: 'heading', text: '第 1 章　范围', pageBreakBefore: true },
      { kind: 'heading', text: '1.1　研究范围', level: 2 },
      { kind: 'paragraph', text: '共 365 条记录[1]。' },
      { kind: 'equation', text: 'M = T / N', caption: '（1）' },
      {
        kind: 'table',
        caption: '表 1',
        rows: [
          ['时段', '日均'],
          ['08', '4.95 / 4.08'],
        ],
      },
      { kind: 'note', text: '先计算再取整。' },
      { kind: 'heading', text: '复核', level: 3 },
      { kind: 'paragraph', text: '保留日历表。' },
      { kind: 'heading', text: '参考文献', pageBreakBefore: true },
      { kind: 'reference', text: '[1] 数据说明。' },
    ],
  });
  const archive = await readOfficeArchive(bytes);
  const xml = text(archive.get(body));
  expect(xml.match(/<w:sectPr>/g)).toHaveLength(2);
  for (const mark of [
    '<w:tblHeader',
    '<w:cantSplit',
    '<w:keepNext',
    ' TOC '.trim(),
    'PAGEREF _Toc',
    'w:leader="dot"',
    'w:val="right"',
  ])
    expect(xml).toContain(mark);
  const { summary } = inspectSubmission(archive);
  expect(summary.fields.contents).toBe(1);
  expect(summary.fields.references).toBe(3);
  expect(summary.fieldChecks.missingBookmarks).toBe(0);
  const blocks = wordIndex(archive, false, true).blocks;
  const entries = blocks.filter((b) => b.kind === 'contents');
  expect(entries).toHaveLength(3);
  expect(entries[0].readOnly).toBe(true);
  expect(blocks.find((b) => b.paragraph === entries[0].targetParagraph)?.text).toBe(
    '第 1 章　范围',
  );
  expect(blocks.some((b) => b.text === '\tM = T / N\t（1）')).toBe(true);
  const doc = await processFile({ name, bytes });
  const nav = doc.pieces.filter((p) => p.contents);
  const first = wordParagraph(doc.pieces, nav[0].contents!.target!)!;
  expect(first.text).toBe('第 1 章　范围');
  expect(nav).toHaveLength(3);
  expect(nav.every((p) => p.readOnly && !select(p).editable)).toBe(true);
  expect(doc.pieces.filter(heading).map((p) => p.text)).toEqual([
    '第 1 章　范围',
    '1.1　研究范围',
    '复核',
    '参考文献',
  ]);
  const prose = section(doc.pieces, first).map((p) => p.text);
  expect(prose).toContain('保留日历表。');
  expect(prose).not.toContain('4.95 / 4.08');
  expect(prose).not.toContain('[1] 数据说明。');
  expect(inspectThesis(doc.pieces).findings).toHaveLength(0);
  const replacement = { find: first.text, replace: '第 1 章　观察时段' };
  await expect(
    editOffice(bytes, {
      replacements: [{ ...replacement, part: body, paragraph: Number(entries[0].paragraph) }],
    }),
  ).rejects.toThrow('generated contents');
  const written = await editOffice(bytes, { replacements: [replacement] });
  expect(written.changes).toBe(1);
  for (const track of [false, true]) {
    const result = await processFile({
      name,
      bytes,
      tracked: track,
      edits: [{ selection: select(first), replacement: replacement.replace }],
    });
    const found = inspectThesis(result.pieces).findings;
    expect(found.map((f) => f.message)).toEqual(['Check this contents entry against its heading']);
    expect(result.pieces.filter((p) => p.contents)).toHaveLength(3);
    expect(
      inspectSubmission(await readOfficeArchive(result.bytes!)).summary.fieldChecks
        .missingBookmarks,
    ).toBe(0);
  }
}, 15000);

test('split TOC switches and nested page fields link only to an unambiguous source bookmark', () => {
  const field = (type: string) => `<w:fldChar w:fldCharType="${type}"/>`;
  const rows = [
    field('begin') +
      '<w:instrText>TO</w:instrText><w:instrText>C \\h</w:instrText>' +
      field('separate') +
      '<w:t>1.1　甲</w:t>' +
      field('begin') +
      '<w:instrText>PAGEREF link</w:instrText>' +
      field('separate') +
      '<w:t>3</w:t>' +
      field('end'),
    '<w:t>1.2　乙</w:t>' + field('end'),
    '<w:bookmarkStart w:id="1" w:name="link"/><w:t>1.1　甲</w:t>',
    '<w:t>2.1　正文</w:t>',
  ];
  function lines(repeat: boolean) {
    const inner = rows.map((r) => '<w:p><w:r>' + r + '</w:r></w:p>').join('');
    const extra = repeat ? '<w:p><w:bookmarkStart w:id="2" w:name="link"/></w:p>' : '';
    return inspectWord(
      new Map([
        [
          body,
          encode(
            `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${inner}${extra}</w:body></w:document>`,
          ),
        ],
      ]),
      true,
    ).stories.get(body)!;
  }
  expect(lines(false).map((l) => l.contents)).toEqual([{ target: 3 }, {}, undefined, undefined]);
  expect(lines(true)[0].contents).toEqual({});
});

test('only ordinary visible inline pictures appear in the picker, never unused or cropped originals', async () => {
  const doc = await createOffice(
    {
      format: 'docx',
      title: '论文插图',
      blocks: [{ kind: 'image', imageAssetId: 'picture', alt: 'test', caption: '图 1　样本' }],
    },
    picture,
  );
  const got = wordFigures(doc);
  expect(got.items[0].caption).toBe('图 1 样本');
  expect(Buffer.from(got.items[0].bytes).toString('base64')).toBe(png);
  expect(rasterInfo(got.items[0].bytes)).toEqual({ width: 1, height: 1, type: 'png' });
  const parts = await readOfficeArchive(doc);
  const xml = text(parts.get(body));
  parts.set('word/media/orphan.png', Buffer.from(png, 'base64'));
  for (const [before, after] of [
    ['<a:srcRect/>', '<a:srcRect l="400"/>'],
    ['<w:drawing>', '<w:rPr><w:vanish/></w:rPr><w:drawing>'],
    ['<a:blip ', '<a:blip r:link="x" '],
    ['<w:drawing>', '<w:del w:id="1"><w:drawing>'],
  ]) {
    expect(xml).toContain(before);
    let changed = xml.replace(before, after);
    if (after.includes('<w:del '))
      changed = changed.replace('</w:drawing>', '</w:drawing></w:del>');
    parts.set(body, encode(changed));
    expect(wordFigures(zipSync(Object.fromEntries(parts))).items).toHaveLength(0);
  }
  parts.set(body, encode(xml));
  const rels = 'word/_rels/document.xml.rels';
  parts.set(
    rels,
    encode(text(parts.get(rels)).replace('Target="media/', 'TargetMode="External" Target="media/')),
  );
  expect(wordFigures(zipSync(Object.fromEntries(parts))).items).toHaveLength(0);
  const tooBig = Buffer.from(png, 'base64');
  tooBig.writeUInt32BE(40000001, 16);
  expect(() => rasterInfo(tooBig)).toThrow();
  expect(() => rasterInfo(encode('<svg/>'))).toThrow();
});

test('user-selected pictures have a separate export path from model drafts', async () => {
  const slide = { title: '问题', takeaway: '', points: [], sources: [1], notes: '第一行\n第二行' };
  const image = { index: 0, data: png, type: 'png' as const, alt: '说明' };
  const model = defenseAnswer(
    JSON.stringify({ slides: [{ ...slide, picture: image, pictures: [image] }] }),
    1,
  );
  expect(model).toEqual([slide]);
  expect(defensePlan(model, 1)).toEqual([slide]);
  for (const invalid of [
    [image, image],
    [{ ...image, index: -1 }],
    [{ ...image, index: 1 }],
    [{ ...image, data: 'https://example.org' }],
    [{ ...image, type: 'svg' }],
    [{ ...image, alt: 'bad\nline' }],
    [{ ...image, source: 'private\nname' }],
  ])
    expect(() => defensePictures(invalid, 1)).toThrow();
  const file = await createDefense(model, ['原文 ¶ 4'], true, 'journal', [
    { ...image, source: '论文 · 图 2-1 · ¶ 6' },
  ]);
  const archive = await readOfficeArchive(file);
  expect(text(archive.get('ppt/slides/slide1.xml'))).toContain('说明');
  expect(text(archive.get('ppt/notesSlides/notesSlide1.xml'))).toContain('原文 ¶ 4');
  expect(text(archive.get('ppt/notesSlides/notesSlide1.xml'))).toContain(
    '插图来源　论文 · 图 2-1 · ¶ 6',
  );
  expect([...archive].filter(([k]) => /^ppt\/media\/.+png$/.test(k))).toHaveLength(1);
  await expect(
    createDefense(model, ['原文'], true, 'journal', [{ ...image, type: 'jpeg' }]),
  ).rejects.toThrow();
});
