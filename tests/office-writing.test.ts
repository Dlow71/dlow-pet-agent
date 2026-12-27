import { expect, test } from 'bun:test';
import { matchQuery, navigationSearch } from '../apps/desktop/src/office/research';
import { revisionRuns } from '../apps/desktop/src/office/revision-diff';
import {
  reviewRequest,
  reviewAnswer,
  reviewChange,
  type OfficeChange,
  type OfficeRequest,
} from '../packages/contracts/src/office';
import { checkClaim, writingHints, wordingAdded } from '../packages/contracts/src/writing';
import { plan, warnings, type Slice, type Piece } from '../apps/desktop/src/office/document';
import {
  markSample,
  prepareScope,
  evidenceOnly,
  writingScope,
} from '../apps/desktop/src/office/review-scope';
import { changeReader } from '../packages/agent-adapter/src/office-preview';

const original: Slice[] = [
  '那天散场时，门口还排着十几个读者。',
  '通过对到访量的观察，我们发现到访量可能增加。',
  '报告第七页',
].map((text, i) => ({ text, key: String(i), editable: i !== 2, offset: 0, label: '¶ ' + (i + 1) }));
const input = (scope: Slice[]) =>
  reviewRequest({
    language: 'zh',
    format: 'docx',
    instruction: '沿用我的语气',
    ...writingScope(scope),
  });
const answer: OfficeChange = {
  id: 2,
  before: original[1].text,
  after: '从记录看，到访量可能增加了。',
  sources: [3],
  reason: '保留不确定性。',
};

test('voice belongs to the chosen text. Marking, reordering and clearing do not change edit permissions or attach the example', () => {
  const picked = markSample(original, 1);
  const request = input(picked);
  expect(request.styleSample).toBe(1);
  expect(request.passages[0]).toEqual({ label: '¶ 1', text: original[0].text, editable: false });
  expect(original[0].editable).toBe(true);
  expect(evidenceOnly(picked)).toEqual(original.slice(1));
  expect(input([picked[1], picked[0]]).styleSample).toBe(2);
  expect(input(picked.slice(1)).styleSample).toBeUndefined();
  expect(markSample(picked, 0)).toEqual(original);
  expect(input(markSample(picked, 3)).passages[0].editable).toBe(true);
  expect(
    input(prepareScope(picked, [{ ...original[0], text: '新的范围' }]).next).styleSample,
  ).toBeUndefined();
  expect(markSample([{ ...original[0], feedback: true }], 1)[0].styleOnly).toBeUndefined();
  const refined = reviewRequest({ ...request, ...writingScope(picked, [answer]) });
  expect(refined.styleSample).toBe(1);
  expect(refined.passages[1].draft).toBe(answer.after);
  expect(refined.passages[0].draft).toBeUndefined();
  expect(JSON.stringify(refined)).not.toContain('styleOnly');
});
test('re-adding a sample keeps its boundaries until the author explicitly changes its role', () => {
  const scope = markSample(original, 1);
  const repeat = { ...original[0], editable: false };
  const kept = prepareScope(scope, [repeat]);
  expect(kept.conflicts).toHaveLength(0);
  expect(kept.next).toEqual(scope);
  expect(evidenceOnly(kept.next)).toEqual(original.slice(1));
  const replace = prepareScope(scope, [original[0]]);
  expect(replace.conflicts).toHaveLength(1);
  expect(replace.base[0].styleOnly).toBe(true);
  expect(replace.next[0].styleOnly).toBeUndefined();
  const snapshot = { ...repeat, external: 'book' };
  const borrowed = markSample([snapshot, original[1]], 1);
  expect(prepareScope(borrowed, [snapshot]).next).toEqual(borrowed);
  expect(prepareScope(borrowed, [{ ...snapshot, text: 'changed' }]).conflicts).toHaveLength(1);
  const piece = {
    ...original[0],
    at: { kind: 'docx', paragraph: 0, part: 'word/document.xml' },
    readOnly: false,
  } as unknown as Piece;
  const patch = { selection: original[0], replacement: '散场后，门外还有读者。' };
  expect(() => plan([piece], [patch])).not.toThrow();
  expect(() => plan([piece], [{ ...patch, selection: scope[0] }])).toThrow();
});
test('no review or streaming suggestion can edit or cite a sample, even when the excerpt used to be editable', () => {
  const request = input(markSample(original, 1));
  const invalid = { ...answer, sources: [1] };
  const result = (sources: number[], change = answer) =>
    JSON.stringify({ summary: '核对了原文。', sources, changes: [change] });
  expect(reviewAnswer(request, result([3])).changes).toEqual([answer]);
  expect(() => reviewAnswer(request, result([1]))).toThrow();
  expect(() => reviewAnswer(request, result([3], invalid))).toThrow();
  expect(() => reviewChange(request, { ...answer, id: 1, before: original[0].text })).toThrow();
  const previews: OfficeChange[] = [];
  const push = changeReader(request, (c) => previews.push(c));
  push(result([], invalid));
  expect(previews).toHaveLength(0);
  for (const override of [
    { styleSample: 0 },
    { styleSample: 1.5 },
    { styleSample: 4 },
    { styleSample: 2 },
    { defense: true },
    { format: 'xlsx' },
  ]) {
    expect(() => reviewRequest({ ...request, ...override } as OfficeRequest)).toThrow();
  }
  expect(() => input(markSample(original, 1).slice(0, 1))).toThrow();
  expect(() =>
    reviewRequest({
      ...request,
      passages: [{ ...request.passages[0], display: 'value' }, ...request.passages.slice(1)],
    }),
  ).toThrow();
});

test('local prompts highlight specific wording. They leave quotations, citations and ordinary connective words alone', () => {
  const text = '“众所周知，”是访谈原话。值得一提的是，本文具有重要的理论意义和现实意义。';
  const items = writingHints(text);
  expect(items.map((h) => h.kind)).toEqual(['throat', 'value']);
  expect(items.map((h) => text.slice(h.start, h.end))).toEqual([
    '值得一提的是，',
    '具有重要的理论意义和现实意义',
  ]);
  expect(
    writingHints('In today’s rapidly changing world, X plays a pivotal role.').map((h) => h.kind),
  ).toEqual(['scene', 'value']);
  expect(writingHints('本文做了调查。本文使用问卷。本文提出一个假设。')[0].kind).toBe('repeated');
  expect(writingHints('我们先回到原始记录。其次，样本在六月出现缺失[1]。')).toEqual([]);
  expect(writingHints("It's worth mentioning that the counter failed.").map((h) => h.kind)).toEqual(
    ['throat'],
  );
  expect(writingHints('He said, “It is worth noting that the counter failed.”')).toEqual([]);
  expect(wordingAdded('原文。', '众所周知，原文。')).toBe(true);
  expect(wordingAdded('众所周知，原文。', '众所周知，原稿。')).toBe(false);
});
test('new certainty and changed polarity stay unchecked even when the numerals are the same', () => {
  for (const [before, after] of [
    ['本研究提示两者相关。', '本研究证明前者导致后者。'],
    ['观察到相关。', '这证明了因果关系。'],
    ['数据未发现差异。', '数据显示差异。'],
    ['The change may be associated with A.', 'A causes the change.'],
    ['We saw improvement.', 'We saw statistically significant improvement.'],
    ['The result is not conclusive.', 'The result is conclusive.'],
  ]) {
    expect(warnings('docx', before, after)).toContain(
      'Check the strength or direction of the claim',
    );
  }
  expect(checkClaim('可能存在差异', '或许存在差异')).toBe(false);
  expect(checkClaim('数据不足以支持结论', '该记录不能证明这一点')).toBe(false);
  expect(checkClaim('样本相关', '可能存在相关')).toBe(false);
  expect(warnings('docx', '在六家分馆中，观察到变化。', '六家分馆都有变化。')).toEqual([]);
  expect(warnings('docx', '原文', '值得一提的是，原文')).toEqual([
    'Review the added stock phrasing',
  ]);
  expect(warnings('xlsx', '关联', '证明')).toEqual([]);
  expect(warnings('docx', '记录为５．１３次', '记录为５．３１次')).toContain(
    'Check changed numbers',
  );
  expect(warnings('docx', '记录为５．１３次', '记录为5.13次')).toEqual([]);
});

test('reversing a comparison or inequality requires review even if every digit stays put', () => {
  for (const [before, after] of [
    ['17 时平均多 5.13 次。', '17 时平均少 5.13 次。'],
    ['上半年增长，下半年下降。', '上半年下降，下半年增长。'],
    ['接种率超过 70%。', '接种率不超过 70%。'],
    ['P＜0.05', 'P ≥ 0.05'],
    ['p < .05', 'p = .05'],
    ['17 时高于 18 时', '17 时低于 18 时'],
    ['The rate rose by 12%.', 'The rate fell by 12%.'],
    ['At most 50 visits', 'At least 50 visits'],
    ['至少 50 条', '50 条'],
    ['p ≠ 0', 'p = 0'],
  ]) {
    for (const format of ['docx', 'pptx'] as const)
      expect(warnings(format, before, after)).toContain(
        'Check the strength or direction of the claim',
      );
  }
  for (const [before, after] of [
    ['上升到 0.23', '增加到 0.23'],
    ['P ≤ 0.05', 'P <= 0.05'],
    ['At most 50 participants', '≤ 50 participants'],
    ['More observations were available.', 'Observations were available.'],
  ])
    expect(checkClaim(before, after)).toBe(false);
});

test('different units and aggregation periods are visible separately from changes to numbers', () => {
  for (const [before, after] of [
    ['200 人次', '200 人'],
    ['200 人次', '200 名读者'],
    ['年均 3.2 万元', '月均 3.2 万元'],
    ['累计 130 万人次', '累计 130 人次'],
    ['日均 9.61 次', '共计 9.61 次'],
    ['2.1 mg', '2.1 g'],
    ['2.1 mg', '2.1'],
    ['20 km/h', '20 m/h'],
    ['20 km/h', '20 km/s'],
    ['12 mg / L', '12 mg/mL'],
    ['55 亿元', '55 万元'],
    ['30 m²', '30 cm²'],
    ['12 people per day', '12 people per month'],
    ['10%', '10 percentage points'],
    ['每月两百人次', '每月两百人'],
    ['10 kg，5 g', '10 g，5 kg'],
  ]) {
    for (const format of ['docx', 'pptx'] as const)
      expect(warnings(format, before, after)).toContain('Check the units or time basis');
  }
  for (const [before, after] of [
    ['200 名读者', '200 人'],
    ['日均 9.61 次', '每天 9.61 次'],
    ['输入 3.2 mg', '输入3.2mg'],
    ['5 ml', '5 mL'],
    ['20 km/h', '20 km / h'],
    ['28 visits per year', '28 annual visits'],
    ['200 人次', '200人次'],
    ['p < 0.5', 'p<0.5'],
    ['35 %', '35 percent'],
    ['1 day', '1 days'],
    ['每月复核记录', '每年复核记录'],
    ['2011 年 8 月', '2011年8月'],
  ])
    expect(warnings('docx', before, after)).not.toContain('Check the units or time basis');
});

test('review highlights leave decimal numbers, neighbouring references and surrounding text intact', () => {
  const a = '17 时平均每天多出 5.13 次[3]。',
    b = '17 时平均每月少了 5.13 人[3]。';
  const runs = revisionRuns(a, b);
  expect(runs.filter((r) => r.change).map(({ change }) => change)).toEqual([1, 2]);
  expect(
    runs
      .filter((r) => !r.change)
      .map((r) => r.before)
      .join(''),
  ).toContain(' 5.13 [3]。');
  expect(revisionRuns('小组 📚 数据。', '小组 👩‍🔬 数据。').filter((r) => r.change)).toEqual([
    { change: 1, before: '📚', after: '👩‍🔬' },
  ]);
  expect(
    revisionRuns('Some observations agree.', 'Some other observations agree.').find((r) => r.change)
      ?.before,
  ).toBe('');
  const same = '这是相同的内容。'.repeat(820);
  const edits = revisionRuns('改前。' + same + '增加。', '改后。' + same + '减少。');
  expect(edits.filter((r) => r.change)).toHaveLength(2);
  const broad = revisionRuns(
    'Study. ' + '甲乙'.repeat(2100) + ' 最后。',
    'Study. ' + 'Numerals '.repeat(740).trimEnd() + ' 最后。',
  );
  expect(broad).toHaveLength(3);
  expect(broad[0].before).toBe('Study. ');
  expect(broad[2].before).toBe(' 最后。');
});

test('both sides of a review round-trip exactly across bounded edits, blank spans and multilingual text', () => {
  let seed = 202612;
  const next = () => (seed = (seed * 48271) % 2147483647);
  const chunks = [
    '\n',
    'a',
    '17',
    '[2]',
    '5.13',
    '\t',
    'e\u0301',
    'é',
    '𝜒',
    '0',
    '今',
    '年',
    '文献',
    '。',
    '、',
    ' ',
    '　',
    '🇨🇳',
    '👩‍🔬',
    '🎤',
    '→',
    '(',
    '≤',
    'آب',
    '\u00a0',
  ];
  const line = () =>
    Array.from({ length: next() % 72 }, () => chunks[next() % chunks.length]).join('');
  for (let i = 0; i < 205; i++) {
    const p = line(),
      q = line();
    const a = p + line() + q,
      b = p + line() + q;
    const parts = revisionRuns(a, b);
    expect(parts.map((s) => s.before).join('')).toBe(a);
    expect(parts.map((s) => s.after).join('')).toBe(b);
    expect(parts.every((s) => s.change || s.before === s.after)).toBe(true);
    expect(parts.every((s) => !/[\p{Cs}]/u.test(s.before + s.after))).toBe(true);
  }
});

test('navigation reuses only the current list, preserving matched positions, order and displayed cells', () => {
  const rows = [
    'Daily 17 时',
    'Daily 18 时',
    '2011-08',
    '5.13',
    '图 5-1',
    '结果',
    '甲'.repeat(4096),
  ].map((text, i) => ({
    message: '',
    piece: {
      at: { kind: 'reference' as const },
      key: String(i),
      label: '表!D' + i,
      text,
      display: i === 3 ? '514' : '',
    },
  }));
  const enter = navigationSearch(rows);
  for (const query of [
    '',
    '  ',
    'day',
    'daily',
    '  DAILY 17',
    'd3 514',
    '2011-',
    '5.13',
    ' 甲  甲 ',
    '结',
    '😀',
    '18',
    '  d3   5.13  ',
    '',
  ]) {
    const old = matchQuery(query);
    expect(enter(query)).toEqual(rows.filter((r) => old(r.piece)));
  }
  const changed = navigationSearch([
    { ...rows[0], piece: { ...rows[0].piece, text: 'Night 18 时' } },
  ]);
  expect(changed('Daily')).toEqual([]);
  expect(changed('NIGHT')).toHaveLength(1);
  expect(enter('Daily')).toHaveLength(2);
});
