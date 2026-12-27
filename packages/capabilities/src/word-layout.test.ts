import { expect, test } from 'bun:test';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { editOffice, readOffice, readFeedback, type ReviewCache } from './office';
import { reviewedWord } from '../test/review-documents';
import { wordNS, type WordLayout } from './word-layout';
import { parse, elements } from './office-xml';
import type { WordFormat } from './word-format-options';

const body = 'word/document.xml';
async function setup(content: string, styles?: string) {
  const parts = unzipSync(await reviewedWord());
  parts[body] = strToU8(strFromU8(parts[body]).replace('<w:body>', '<w:body>' + content));
  if (styles)
    parts['word/styles.xml'] = strToU8(
      '<w:styles xmlns:w="' + wordNS + '">' + styles + '</w:styles>',
    );
  return zipSync(parts);
}
const read = async (bytes: Uint8Array, cache?: ReviewCache) =>
  (await readOffice(bytes, 0, cache, { layout: true })) as {
    layoutId: string;
    blocks: Array<WordLayout & { text: string; paragraph: number }>;
  };
const format = (bytes: Uint8Array, layoutId: string, set: WordFormat, paragraphs = [0]) =>
  editOffice(bytes, { formatting: { layoutId, groups: [{ paragraphs, set }] } });

test('Word copy merges direct values with defaults and paragraph styles without changing review threads, plain text or emphasis', async () => {
  const bytes = await setup(
    '<w:p><w:pPr><w:pStyle w:val="Sample"/><w:spacing w:after="80"/></w:pPr><w:r><w:rPr><w:sz w:val="25"/></w:rPr><w:t>学校样段</w:t></w:r></w:p>',
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="仿宋"/><w:sz w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:pPr><w:spacing w:before="60" w:line="360" w:lineRule="auto"/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Sample"><w:basedOn w:val="Normal"/><w:pPr><w:ind w:firstLineChars="200"/><w:jc w:val="both"/></w:pPr><w:rPr><w:rFonts w:eastAsia="宋体"/></w:rPr></w:style>',
  );
  const cache: ReviewCache = {};
  const { blocks, layoutId } = await read(bytes, cache);
  const sample = blocks[0];
  expect(sample.format).toEqual({
    latin: 'Times New Roman',
    eastAsia: '宋体',
    sizePt: 12.5,
    align: 'both',
    lineMultiple: 1.5,
    beforePt: 3,
    afterPt: 4,
    firstLineChars: 2,
  });
  expect(sample.styleId).toBe('Sample');
  expect(((await readOffice(bytes, 0, cache)) as any).blocks[0].format).toBeUndefined();
  expect((await read(bytes, cache)).blocks[0].format).toEqual(sample.format);
  const edited = await format(bytes, layoutId, sample.format, [1, 2]);
  expect(edited.changes).toBe(2);
  const updated = await read(edited.bytes, cache);
  expect(updated.layoutId).not.toBe(layoutId);
  expect(updated.blocks.map((b) => b.text)).toEqual(blocks.map((b) => b.text));
  expect(updated.blocks[2].format).toEqual(sample.format);
  expect(updated.blocks[2].styleId).toBe('Normal');
  const original = await readFeedback(bytes, 'docx');
  const formatted = await readFeedback(edited.bytes, 'docx');
  if (!('reviewId' in original && 'reviewId' in formatted))
    throw new Error('Missing Word feedback versions');
  const { reviewId: beforeId, ...beforeFeedback } = original;
  const { reviewId: afterId, ...afterFeedback } = formatted;
  expect(beforeId).toMatch(/^comments-/);
  expect(afterId).toMatch(/^comments-/);
  expect(afterId).not.toBe(beforeId);
  expect(afterFeedback).toEqual(beforeFeedback);
  await expect(
    editOffice(edited.bytes, {
      replies: { reviewId: String(beforeId), items: [{ commentId: 'c-7', text: '已核对格式。' }] },
    }),
  ).rejects.toThrow('Read the current Word comments again');
  const old = unzipSync(bytes),
    after = unzipSync(edited.bytes);
  for (const key in old) if (key !== body) expect(after[key]).toEqual(old[key]);
  const p = elements(parse(after[body]), wordNS, 'p')[2];
  expect(elements(p, wordNS, 'b')).toHaveLength(1);
  expect(elements(p, wordNS, 'sz')).toHaveLength(4);
  expect(elements(p, wordNS, 'commentRangeStart')).toHaveLength(1);
  await expect(format(edited.bytes, layoutId, sample.format)).rejects.toThrow('version');
  await expect(format(edited.bytes, updated.layoutId, sample.format, [2])).rejects.toThrow(
    'already',
  );
});
test('format preserves unrelated inline styles, replaces conflicting units and reopens the emitted XML', async () => {
  const bytes = await setup(
    '<w:p><w:pPr><w:spacing w:lineRule="atLeast" w:line="180" w:beforeAutospacing="1"/><w:ind w:left="420" w:firstLine="440"/></w:pPr><w:r><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia"/><w:i/><w:sz w:val="28"/></w:rPr><w:t>示例</w:t></w:r><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>Example</w:t></w:r></w:p>',
  );
  const { layoutId, blocks } = await read(bytes);
  expect(blocks[0].mixed).toContain('sizePt');
  expect(blocks[0].format).toMatchObject({ firstLinePt: 22, lineAtLeastPt: 9 });
  expect(blocks[0].format).not.toHaveProperty('sizePt');
  await expect(format(bytes, layoutId, { sizePt: 11 })).rejects.toThrow('mixed');
  const set = {
    firstLineChars: 2,
    lineExactPt: 22.5,
    beforePt: 0,
    eastAsia: '黑体',
    latin: 'Arial',
  };
  const out = await format(bytes, layoutId, set);
  const after = (await read(out.bytes)).blocks[0];
  expect(after.format).toMatchObject(set);
  expect(after.mixed).toContain('sizePt');
  const p = strFromU8(unzipSync(out.bytes)[body]).split('</w:p>')[0];
  expect(p).toContain('w:left="420"');
  expect(p).not.toMatch(/Theme=|w:lineRule="atLeast"/);
  expect(p).toContain('w:firstLine="560"');
  expect(p).toContain('w:firstLineChars="200"');
  expect(p).toContain('w:i');
  expect(p).toContain('w:sz w:val="28"');
  expect(p).toContain('w:sz w:val="24"');
});
test('automatic fields spanning paragraphs, tables, tracked runs and protected documents never receive blind formatting', async () => {
  const bytes = await setup(
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText>TOC</w:instrText><w:fldChar w:fldCharType="separate"/></w:r></w:p><w:p><w:r><w:t>Looks like ordinary text</w:t></w:r></w:p><w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Table cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
  );
  const { blocks, layoutId } = await read(bytes);
  const blocked = blocks.filter((b) => [1, 3, 7].includes(b.paragraph));
  expect(blocked.map((b) => b.formatBlocked)).toEqual([
    'field',
    'nested-or-strict',
    'field-or-rich-content',
  ]);
  for (const { paragraph } of blocked)
    await expect(format(bytes, layoutId, { align: 'center' }, [4, paragraph])).rejects.toThrow(
      'manual review',
    );
  const restricted = await reviewedWord('protected');
  await expect(
    format(restricted, (await read(restricted)).layoutId, { beforePt: 12 }),
  ).rejects.toThrow('read-only');
});
test('layout requests reject conflicting patches, unsupported attributes, duplicate positions and missing targets', async () => {
  const bytes = await reviewedWord(),
    { layoutId } = await read(bytes);
  for (const set of [
    {},
    { sizePt: -1 },
    { sizePt: 12.25 },
    { lineMultiple: 1, lineExactPt: 10 },
    { firstLinePt: 2, firstLineChars: 3 },
    { link: 'bad' },
    { align: 'outside' },
    { latin: 'bad\\font' },
    { sizePt: Infinity },
  ])
    await expect(format(bytes, layoutId, set as WordFormat)).rejects.toThrow();
  await expect(format(bytes, layoutId, { sizePt: 12 }, [0, 0])).rejects.toThrow('once');
  await expect(format(bytes, layoutId, { sizePt: 12 }, [0, 123456])).rejects.toThrow('No body');
  await expect(
    editOffice(bytes, {
      formatting: { layoutId, groups: [{ paragraphs: [0], set: { align: 'center' } }] },
      replacements: [{ find: 'Study', replace: 'Memo' }],
    }),
  ).rejects.toThrow('alone');
});

test('changing type size refreshes the twip fallback for character indents, and respects explicit revision-tracking settings', async () => {
  const original = await setup(
    '<w:p><w:pPr><w:ind w:firstLineChars="200" w:firstLine="440"/></w:pPr><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>正文样段</w:t></w:r></w:p>',
  );
  const tracked = (state: string) => {
    const parts = unzipSync(original);
    parts['word/settings.xml'] = strToU8(
      '<w:settings xmlns:w="' + wordNS + '"><w:trackRevisions w:val="' + state + '"/></w:settings>',
    );
    return zipSync(parts);
  };
  const on = tracked('true'),
    off = tracked('0');
  await expect(format(on, (await read(on)).layoutId, { sizePt: 12 })).rejects.toThrow(
    'track revisions',
  );
  const changed = await format(off, (await read(off)).layoutId, { sizePt: 12 });
  const xml = strFromU8(unzipSync(changed.bytes)[body]);
  expect(xml).toContain('w:firstLineChars="200"');
  expect(xml).toContain('w:firstLine="480"');
  const readback = await read(changed.bytes);
  expect(readback.blocks[0].format).toMatchObject({ firstLineChars: 2, sizePt: 12 });
  const physical = await format(changed.bytes, readback.layoutId, { firstLinePt: 18 });
  expect(strFromU8(unzipSync(physical.bytes)[body]).split('</w:p>')[0]).not.toContain(
    'firstLineChars=',
  );
  expect((await read(physical.bytes)).blocks[0].format.firstLinePt).toBe(18);
});
