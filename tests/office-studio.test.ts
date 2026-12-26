import { createDefense } from '../packages/capabilities/src/defense';
import { defenseAnswer } from '../packages/contracts/src/defense';

import { expect, test } from 'bun:test';
import { processFile, refreshedChart } from '../apps/desktop/src/office/engine';
import {
  cellName,
  coordinate,
  plan,
  select,
  validateCell,
  warnings,
  type Piece,
} from '../apps/desktop/src/office/document';
import { SourceCache } from '../apps/desktop/src/office/source-cache';
import { matchesOpenFile } from '../apps/desktop/electron/office-owner';
import { changeReader } from '../packages/agent-adapter/src/office-preview';
import {
  inspectThesis,
  section,
  notebookTopics,
  matchQuery,
} from '../apps/desktop/src/office/research';
import { reviewAnswer, reviewRequest } from '../packages/contracts/src/office';
import {
  createOffice,
  readOfficeArchive,
  readOffice,
  editOffice,
} from '../packages/capabilities/src/office';

test('macOS Office ownership requires the exact device and inode on one descriptor', () => {
  const file = { dev: 16777229n, ino: 918273645546372819n };
  const dev = 'D0x100000d\n';
  const ino = 'i918273645546372819\n';
  expect(matchesOpenFile('p9\nf44\n' + dev + ino, file)).toBe(true);
  expect(matchesOpenFile('p9\nf44\n' + ino + dev, file)).toBe(true);
  expect(matchesOpenFile('p9\nf44\n' + dev + 'f45\n' + ino, file)).toBe(false);
  expect(matchesOpenFile('p9\nf44\n' + dev + 'p10\nf45\nD0x100000e\n' + ino, file)).toBe(false);
  expect(matchesOpenFile('p9\nf44\n' + dev + 'i918273645546372818\n', file)).toBe(false);
  expect(matchesOpenFile('', file)).toBe(false);
});

test('exact Word offset across repeated paragraphs and native revisions in an independent OOXML read', async () => {
  const name = '论文.docx';
  const bytes = await createOffice({
    format: 'docx',
    title: '研究进展',
    paragraphs: ['发现甲，发现甲。', '发现甲，发现甲。'],
  });
  const { pieces } = await processFile({ name, bytes });
  const selection = select(pieces[2], 4, 3);
  const edit = { selection, replacement: '观察到乙' };
  for (const tracked of [false, true]) {
    const output = await processFile({ name, bytes, edits: [edit], tracked });
    expect(output.pieces.map((p) => p.text)).toEqual([
      '研究进展',
      '发现甲，发现甲。',
      '发现甲，观察到乙。',
    ]);
    const xml = new TextDecoder().decode(
      (await readOfficeArchive(output.bytes!)).get('word/document.xml'),
    );
    expect(/<w:ins\b/.test(xml)).toBe(tracked);
    expect(/<w:del\b/.test(xml)).toBe(tracked);
    expect(xml).toContain('观察到乙');
  }
  expect(() => plan(pieces, [edit, edit])).toThrow();
  for (const patch of [
    { editable: false },
    { offset: 5 },
    { external: 'reference' },
    { text: 'old text' },
  ])
    expect(() =>
      plan(pieces, [{ selection: { ...selection, ...patch }, replacement: 'updated' }]),
    ).toThrow();
  expect((await processFile({ bytes, name })).pieces[2].text).toBe('发现甲，发现甲。');
}, 30000);

test('independent workbook reader sees recalculated formula and preserves unrelated inputs', async () => {
  const name = '分析.xlsx';
  const seed = await createOffice({
    format: 'xlsx',
    title: 'Sample',
    sheetName: '数据',
    rows: [
      ['组别', '观察数'],
      ['甲', 3],
      ['乙', 5],
      ['总计', 8],
    ],
  });
  const { bytes } = await editOffice(seed, {
    cells: [{ sheet: '数据', cell: 'B4', formula: { function: 'SUM', range: 'B2:B3' } }],
  });
  const { pieces } = await processFile({ name, bytes });
  const cell = pieces.find((p) => p.label === '数据!B2')!;
  const output = await processFile({
    name,
    bytes,
    edits: [{ selection: select(cell), replacement: '7' }],
  });
  const cells = (await readOffice(output.bytes!)).blocks as {
    value: number;
    formula?: string;
    cell: string;
  }[];
  expect(cells.find((c) => c.cell === 'B4')).toMatchObject({ value: 12, formula: 'SUM(B2:B3)' });
  expect(cells.find((c) => c.cell === 'B3')?.value).toBe(5);
  for (const input of [
    '=WEBSERVICE("a")',
    '=HYPERLINK("abc")',
    '+2',
    "='[Data]Sheet1'!A1",
    "=cmd|'x'!A0",
    '=@A1',
  ])
    expect(() => validateCell(input, false)).toThrow();
  expect(() => validateCell('12', true)).toThrow();
  expect(() => validateCell('=IFERROR(SUM($B$2:B3)/C1,0)', true)).not.toThrow();
  expect(coordinate(cellName(2047, 701))).toEqual({ row: 2047, col: 701 });
}, 30000);

test('slide identity distinguishes identical titles and retains theme, notes and layout', async () => {
  const name = '答辩.pptx';
  const bytes = await createOffice({
    format: 'pptx',
    title: '报告',
    slides: [
      { title: '相同标题', bullets: ['甲'] },
      { title: '相同标题', bullets: ['乙'] },
    ],
  });
  const { pieces } = await processFile({ name, bytes });
  const selected = pieces.find(
    (p) => p.text === '相同标题' && p.at.kind === 'pptx' && p.at.page === 2,
  )!;
  const output = await processFile({
    name,
    bytes,
    edits: [{ selection: select(selected), replacement: '第二页' }],
  });
  const blocks = (await readOffice(output.bytes!)).blocks as { slide: number; text: string }[];
  expect(blocks.some((p) => p.slide === 1 && p.text === '相同标题')).toBe(true);
  expect(blocks.some((p) => p.slide === 2 && p.text === '第二页')).toBe(true);
  const before = await readOfficeArchive(bytes),
    after = await readOfficeArchive(output.bytes!);
  for (const [name, data] of before)
    if (/notesSlides|slideLayouts|theme|slideMasters/.test(name))
      expect(after.get(name)).toEqual(data);
}, 30000);

test('model boundary strips internal addresses and refuses stale, duplicate and reference-only proposals', () => {
  const input = reviewRequest({
    format: 'docx',
    language: 'zh',
    instruction: '润色',
    passages: [
      { label: '¶ 4', text: '结论', editable: true, ...{ key: 'private', path: 'private' } },
      { label: 'p. 3', text: '资料', editable: false },
    ],
  });
  expect(JSON.stringify(input)).not.toContain('private');
  const change = { id: 1, before: '结论', after: '主要结论', reason: 'clarify', sources: [2] };
  const answer = (...changes: unknown[]) =>
    reviewAnswer(input, JSON.stringify({ summary: '核对结果', changes }));
  expect(answer(change).changes[0]).toEqual(change);
  for (const patch of [
    { id: 2, before: '资料' },
    { id: 3 },
    { before: '过期' },
    { after: '结论' },
    { after: '新\n段' },
    { sources: [9] },
  ])
    expect(() => answer({ ...change, ...patch })).toThrow();
  expect(() => answer(change, change)).toThrow();
  expect(warnings('docx', '增长 10% [2]', '增长 20% [1]')).toHaveLength(2);
  expect(() => reviewRequest({ ...input, passages: Array(25).fill(input.passages[0]) })).toThrow();
});

test('thesis checks identify missing and unused numbered references and isolate abstract content', () => {
  const pieces: Piece[] = [
    '摘要',
    '观察结果 [1–3]',
    '关键词：样本',
    '结论',
    '待补充',
    '参考文献',
    '[1] 甲',
    '[3] 乙',
    '[3] 重复',
    '[4] 丙',
  ].map((text, i) => ({
    key: String(i),
    text,
    label: '¶ ' + i,
    at: { kind: 'docx', paragraph: String(i), story: 'body' },
  }));
  expect(section(pieces, pieces[0])).toEqual([pieces[1]]);
  for (const keyword of ['关键词  样本', 'Key words   sample', 'Keywords: study']) {
    pieces[2].text = keyword;
    expect(section(pieces, pieces[0])).toEqual([pieces[1]]);
  }
  const { findings, links } = inspectThesis(pieces);
  expect(links[0]).toEqual({ number: 1, entry: pieces[6], uses: [pieces[1]] });
  expect(links[1]).toEqual({ number: 2, entry: undefined, uses: [pieces[1]] });
  expect(links[3].uses).toHaveLength(0);
  pieces[3].text = '第二处引用 [1, 3] [1]';
  expect(inspectThesis(pieces).links[0].uses).toEqual([pieces[1], pieces[3]]);
  expect(findings.map((f) => [f.message, f.detail])).toEqual([
    ['Unresolved placeholder', undefined],
    ['Duplicate reference number', '[3]'],
    ['Reference number missing', '[2]'],
    ['No matching citation', '[4]'],
  ]);
});

test('citation links recognize full-width punctuation, section numbers and Chinese material indexes without pairing ambiguous entries', () => {
  const pieces: Piece[] = [
    '结果见［ １，２－４；６ ］，补充资料【２】。',
    '请另查[25–2]',
    '第 6 章 参 考 文 献：',
    '〔1〕甲',
    '［２］乙',
    '[2] 同号另一篇',
    '3． 丙',
    '4、 丁',
    '6. 其他',
  ].map((text, i) => ({
    key: String(i),
    text,
    label: '¶ ' + (i + 1),
    at: { kind: 'docx', paragraph: String(i + 1), story: 'body' },
  }));
  const result = inspectThesis(pieces);
  expect([...result.citations.keys()]).toEqual([1, 2, 3, 4, 6]);
  expect(result.links[1].entry).toBeUndefined();
  expect(result.links[1].candidates).toEqual([pieces[4], pieces[5]]);
  expect(result.links[1].uses).toEqual([pieces[0]]);
  expect(result.findings.map((f) => f.message)).toEqual([
    'Check citation range',
    'Duplicate reference number',
  ]);
  expect(result.partial).toBe(false);
  const materials = inspectThesis([{ ...pieces[2], text: '材料索引' }, pieces[3], pieces[4]]);
  expect(materials.citations.size).toBe(0);
  expect(materials.bibliography.size).toBe(2);
  expect(materials.findings.map((f) => f.message)).toEqual([
    'No matching citation',
    'No matching citation',
  ]);
});
test('a truncated citation index never infers that later references are unused', () => {
  const pieces: Piece[] = ['[1-99]'.repeat(1020), 'Works Cited', '[120] Entry'].map((text, i) => ({
    key: String(i),
    text,
    label: String(i),
    at: { kind: 'docx', story: 'body', paragraph: String(i) },
  }));
  const report = inspectThesis(pieces);
  expect(report.partial).toBe(true);
  expect(report.findings.some((f) => f.message === 'No matching citation')).toBe(false);
});
test('defense slides keep source positions in speaker notes, reject unknown citations and reopen as text', async () => {
  const slide = {
    title: '研究结果',
    takeaway: '样本限于六家分馆',
    points: ['逐月比较', '到访人次', '保留局限'],
    notes: '区分到访与独立人数。',
    sources: [1, 2],
  };
  expect(() => defenseAnswer(JSON.stringify({ slides: [slide] }), 1)).toThrow();
  const slides = defenseAnswer(JSON.stringify({ slides: Array(12).fill(slide) }), 2);
  const bytes = await createDefense(slides, ['论文.docx · ¶ 8', '样本.xlsx · 数据!B2'], true);
  const notes = new TextDecoder().decode(
    (await readOfficeArchive(bytes)).get('ppt/notesSlides/notesSlide12.xml'),
  );
  expect(notes).toContain('论文.docx · ¶ 8');
  expect(notes).toContain('样本.xlsx · 数据!B2');
  const deck = await processFile({ name: '答辩.pptx', bytes });
  expect(deck.pieces.filter((p) => p.text === slide.title && !p.readOnly)).toHaveLength(12);
}, 30000);

test('chart caches follow the reopened sheet and retain their original range and style', () => {
  const xml =
    '<c:ser><c:idx val="3"/><c:numRef><c:f>试点!$C$5:$C$6</c:f><c:numCache><c:pt idx="0"><c:v>1208</c:v></c:pt><c:pt idx="1"><c:v>950</c:v></c:pt></c:numCache></c:numRef></c:ser>';
  const values = new Map([
    ['试点!C5', 1200],
    ['试点!C6', 950],
    ['其他!C5', 100],
  ]);
  expect(refreshedChart(xml, values)).toBe(xml.replace('1208', '1200'));
  expect(refreshedChart(xml, new Map())).toBe(xml);
  const other = xml.replace('$C$6', '$D$6');
  expect(refreshedChart(other, values)).toBe(other);
});

test('notebook topics distinguish explicit links from citation numbers and collapse duplicate names', () => {
  expect(
    notebookTopics('正文 [1] [[到访人次]] [[  Study  Group ]] [[study group]] [[ ]] [[到访人次]]'),
  ).toEqual(['到访人次', 'Study Group']);
  expect(notebookTopics('[[第\n二章]] [12]')).toEqual([]);
});

test('numeric risk flags include negative signs and written counts', () => {
  expect(warnings('docx', '增加两百人次', '增加五百人次')).toContain('Check changed numbers');
  expect(warnings('xlsx', '15', '-15')).toContain('Check changed numbers');
});

test('incremental previews obey selection boundaries through split Unicode, quotes and braces', () => {
  const request = reviewRequest({
    format: 'docx',
    language: 'en',
    instruction: 'Revise',
    passages: [
      { text: 'A', label: '¶ 1', editable: true, draft: 'First draft' },
      { text: 'B', label: '¶ 2', editable: false },
    ],
  });
  const first = {
    id: 1,
    before: 'A',
    after: 'A "quote" and {braces} 🔬',
    reason: 'Evidence',
    sources: [2],
  };
  const previews: unknown[] = [];
  const append = changeReader(request, (c) => previews.push(c));
  const prefix = '{"summary":"Sample","changes":[' + JSON.stringify(first);
  for (let i = 0; i < prefix.length - 1; i++) append(prefix[i]);
  expect(previews).toEqual([]);
  append('}');
  expect(previews).toEqual([first]);
  append(',' + JSON.stringify({ ...first, id: 2, before: 'B' }) + ']}');
  expect(previews).toEqual([first]);
  expect(() =>
    reviewRequest({ ...request, passages: [{ ...request.passages[1], draft: 'No' }] }),
  ).toThrow();
});

test('local source cache evicts stale and large entries and matches words consistently', () => {
  const cache = new SourceCache(1100);
  const p: Piece = {
    key: 'p',
    text: '试点组',
    label: 'Data!D8',
    at: { kind: 'reference' },
    display: '150',
  };
  expect(matchQuery(' 试点   d8  150 ')(p)).toBe(true);
  expect(matchQuery(' 试点 151 ')(p)).toBe(false);
  cache.put('a', 'v1', [p]);
  cache.put('b', 'v2', [p]);
  expect(cache.get('a')!.base).toBe('v1');
  cache.put('c', 'v3', [p]);
  expect(cache.get('b')).toBeUndefined();
  cache.put('a', 'updated', [{ ...p, text: 'x'.repeat(600) }]);
  expect(cache.get('a')).toBeUndefined();
  expect(cache.get('c')!.pieces[0]).toEqual(p);
});
