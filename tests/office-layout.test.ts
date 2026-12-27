import { expect, test } from 'bun:test';
import { links } from '../packages/capabilities/src/presentation-xml';
import { officeDesigns, type OfficeDesign } from '../packages/contracts/src/office-design';
import {
  composeSlide,
  type SlideCopy,
  type SlidePlan,
} from '../packages/contracts/src/slide-layout';
import { ems, typeset } from '../packages/contracts/src/slide-type';
import {
  createOffice,
  readOfficeArchive,
  readOffice,
  editOffice,
} from '../packages/capabilities/src/office';
import { processFile } from '../apps/desktop/src/office/engine';
import {
  excerptSlide,
  inspectSlide,
  moveToNotes,
  splitNotes,
} from '../apps/desktop/src/office/defense-draft';

function verify(plan: SlidePlan) {
  const elements = plan.elements.filter((r) => r.kind !== 'rule');
  for (const [i, row] of elements.entries()) {
    if (!(
      row.x >= 0 &&
      row.y >= 0 &&
      row.w > 0 &&
      row.h > 0 &&
      row.x + row.w <= 960.01 &&
      row.y + row.h <= 540.01
    ))
      throw Error('bounds ' + plan.intent);
    if (
      row.kind === 'text' &&
      (row.overflow || row.lines.some((s) => ems(s) * row.size > row.w * 1.005))
    )
      throw Error('overflow ' + plan.intent);
    for (const e of elements.slice(i + 1)) {
      if (
        Math.min(row.x + row.w, e.x + e.w) > Math.max(row.x, e.x) + 0.1 &&
        Math.min(row.y + row.h, e.y + e.h) > Math.max(row.y, e.y) + 0.1
      )
        throw Error('overlap ' + plan.intent);
    }
  }
}
test('defense layout has no overlapping peers for titles, figures, statistics, dense charts and multilingual copy', () => {
  const intents = new Set<string>();
  const chart = {
    kind: 'line',
    labels: Array.from({ length: 24 }, (_, i) => String(i)),
    series: [{ name: '租用次数' }],
  };
  for (const design of officeDesigns)
    for (const title of [
      '数据从何而来？',
      '“新图”可以还原每日的总量吗？',
      'Same hours, different denominators',
      '日均值如何变化？\nOne missing row.',
    ]) {
      const fit = (
        body: Partial<SlideCopy>,
        options: {
          design?: OfficeDesign;
          imageRatio?: number;
          table?: { rows: (string | number)[][] };
          chart?: typeof chart;
        } = {},
      ) => {
        const copy: SlideCopy = { title, caption: '表 4-1　·　2011 年 8 月', bullets: [], ...body };
        const result = composeSlide(copy, { design, index: 1, total: 10, ...options });
        expect(result.issue).toBeUndefined();
        verify(result);
        intents.add(result.intent);
        for (const text of [title, copy.takeaway, copy.caption, ...copy.bullets].filter(Boolean))
          expect(
            result.elements.filter((el) => el.kind === 'text' && el.text === text).length,
          ).toBe(1);
      };
      const bullets = ['有记录的日期。', '全月的日期。'];
      fit({ bullets });
      fit({ layout: 'opening', bullets });
      fit(
        { takeaway: 'A single table' },
        {
          table: {
            rows: [
              ['Time', '租用次数'],
              ['17:00', 14208],
            ],
          },
        },
      );
      fit({ layout: 'opening', takeaway: '华盛顿都会区' }, { imageRatio: 1 });
      fit({ bullets }, { imageRatio: 1.5 });
      fit({ bullets }, { chart });
      fit({ takeaway: '5.13 次', bullets });
      fit({
        measures: [
          { label: '17 时', value: '458.32' },
          { label: '18 时', value: '467.93', detail: '缺一天记录' },
        ],
      });
      fit({ layout: 'statement', takeaway: 'Use a consistent denominator.' });
      fit({ layout: 'sequence', bullets: [...bullets, '共同覆盖日期。'] });
      fit({ bullets: Array.from({ length: 6 }, (_, i) => '第 ' + (i + 1) + ' 条观察') });
    }
  expect(intents.size).toBe(10);
  const options = { design: 'journal' as const, index: 0, total: 2 };
  expect(composeSlide({ title: '一', layout: 'comparison', bullets: ['甲'] }, options).issue).toBe(
    'comparison',
  );
  expect(composeSlide({ title: '一', layout: 'sequence', bullets: [] }, options).issue).toBe(
    'sequence',
  );
  expect(composeSlide({ title: '一', bullets: ['过长'.repeat(890)] }, options).issue).toBe('point');
  expect(() =>
    composeSlide({ title: '一', bullets: [] }, { ...options, imageRatio: NaN }),
  ).toThrow();
  const source = '观察发现，变化仅为4.88%。“差异有多大？”';
  const block = typeset(
    source,
    'point',
    { x: 0, y: 0, w: 132, h: 380 },
    { min: 20, max: 20, color: '000000' },
  );
  expect(block.lines.join('')).toBe(source);
  expect(block.lines.every((s) => !/^([，。！？%”])/.test(s) && !s.endsWith('“'))).toBe(true);
});

test('the local outline preserves caveats, decimals, abbreviations and references, including long notes', () => {
  const s = excerptSlide(
    {
      text: 'Dr. Li observed 3.14 units. Rates may differ. Rates may differ. More evidence is needed.',
    },
    4,
  );
  expect(s.title).toBe('Dr. Li observed 3.14 units.');
  expect(s.takeaway).toBe('Rates may differ.');
  expect(s.points).toEqual(['More evidence is needed.']);
  const first = '研究样本'.repeat(17) + '，尚不能排除季节因素。';
  const draft = excerptSlide({ text: first + '其他条件未变。' }, 3);
  expect(draft.title).toBe('');
  expect(draft.notes).toContain(first);
  expect(inspectSlide(draft, 'journal', 0, 1, true).problem).toBeDefined();
  const single = { ...excerptSlide({ text: '只取这一句。' }, 2), sources: [2, 3] };
  expect(inspectSlide(single, 'academic', 0, 1, true).plan?.issue).toBeUndefined();
  const notes = '月度差异为 3.14 次。'.repeat(110);
  const split = splitNotes({ ...single, notes })!;
  expect(split).toHaveLength(2);
  expect(split.map((s) => s.notes).join('')).toBe(notes);
  expect(split[1].sources).toEqual([2, 3]);
  expect(splitNotes({ ...single, notes: '字'.repeat(1210) })).toBeUndefined();
  const moved = moveToNotes({ ...single, points: [single.notes, '第二条'] });
  expect(moved.notes).toBe(single.notes + '\n第二条');
  expect(inspectSlide({ ...single, notes: ' ' }, 'academic', 0, 1, true).problem).toBeUndefined();
  expect(
    inspectSlide({ ...single, notes: 'a'.repeat(1201) }, 'academic', 0, 1, true).problem,
  ).toContain('notes');
});

test('native charts, individual figures and notes stay editable and no chart values are rounded on disk', async () => {
  const title = '两种均值的差额';
  const chart = {
    kind: 'column' as const,
    labels: ['1 月', '2 月', '3 月'],
    series: [{ name: '差额（次）', values: [0, 123.456, 9.9] }],
  };
  const bytes = await createOffice({
    format: 'pptx',
    title,
    design: 'journal',
    slides: [
      { title, chart, bullets: [], notes: '看原值。\n四舍五入只用于显示。' },
      {
        title: '对照',
        bullets: [],
        measures: [
          { label: '17 时', value: '17.29 次' },
          { label: '18 时', value: '16.00 次' },
        ],
      },
      { title, chart: { ...chart, kind: 'bar' }, bullets: [] },
    ],
  });
  const parts = await readOfficeArchive(bytes);
  const str = (key: string) => new TextDecoder().decode(parts.get(key));
  // PptxGenJS assigns chart IDs across decks in the same process.
  const targets = [...links(parts, 'ppt/slides/slide1.xml', 'chart').values()];
  expect(targets).toHaveLength(1);
  const xml = str(targets[0]);
  expect(xml).toContain('123.456');
  expect(xml).toContain('AC4427');
  expect(xml).not.toContain('29645C');
  const [barPath] = links(parts, 'ppt/slides/slide3.xml', 'chart').values();
  expect(str(barPath)).toMatch(/<c:catAx>[\s\S]*?<c:orientation val="maxMin"/);
  expect(str(barPath)).toMatch(/<c:valAx>[\s\S]*?<c:crosses val="max"/);
  expect(str('ppt/slides/slide2.xml')).toContain('17.29 次');
  expect(str('ppt/slides/slide2.xml')).not.toContain('<p:pic>');
  expect(str('ppt/notesSlides/notesSlide1.xml')).toContain('四舍五入只用于显示');
  for (const invalid of [
    { bullets: [], layout: 'opening', chart },
    { bullets: [], measures: [{ label: '甲', value: '1' }] },
    {
      bullets: ['正文'],
      measures: [
        { label: '甲', value: '1' },
        { label: '乙', value: '2' },
      ],
    },
    { bullets: ['x'.repeat(1999)] },
    { bullets: ['甲'], layout: 'comparison' },
  ])
    await expect(
      createOffice({ format: 'pptx', title, slides: [{ title, ...invalid } as any] }),
    ).rejects.toThrow();
});

test('named sheets keep text literal, typed formats, freeze panes, print headers, verified formulas and filters excluding the last total', async () => {
  const name = 'report.xlsx';
  const bytes = await createOffice({
    format: 'xlsx',
    title: '核对',
    design: 'journal',
    sheets: [
      {
        name: '原始',
        rows: [
          ['周', '借阅', '活跃'],
          ['=D2', 8, true],
          ['乙', 24, false],
          ['合计', { expression: '=SUM(B2:B3)' }],
        ],
        filter: true,
        freezeFirstColumn: true,
        summaryRow: true,
        formats: ['auto', 'integer'],
      },
      {
        name: '结果',
        rows: [
          ['类别', '占比'],
          ['首周', { expression: "='原始'!B2/'原始'!B4" }],
        ],
        formats: ['auto', 'percent'],
      },
    ],
  });
  const archive = await readOfficeArchive(bytes);
  const s = new TextDecoder().decode(archive.get('xl/worksheets/sheet1.xml'));
  expect(s).toContain('xSplit="1"');
  expect(s).toContain('ySplit="1"');
  expect(s).toContain('autoFilter ref="A1:C3"');
  expect(new TextDecoder().decode(archive.get('xl/workbook.xml'))).toContain('Print_Titles');
  expect(s).not.toContain('<f>D2');
  const read = await processFile({ name, bytes });
  expect(read.pieces.find((p) => p.label === '结果!B2')?.display).toBe('25.00%');
  expect(read.pieces.find((p) => p.label === '原始!A2')?.at).toMatchObject({ formula: false });
  const changed = await editOffice(bytes, { cells: [{ sheet: '原始', cell: 'B2', value: 24 }] });
  expect(changed.recalculated).toBe(2);
  expect(
    (await readOffice(changed.bytes)).blocks.find((b) => b.sheet === '结果' && b.cell === 'B2'),
  ).toMatchObject({ value: 0.5 });
}, 10000);

test('PPT tables preserve cells in order, accept a targeted cell edit and reject overflow', async () => {
  const title = 'Peak by month';
  const rows = [
    ['Month', '租用次数', 'Category'],
    ['May', 0, 'A & B'],
    ['Aug', -31, ''],
  ];
  const table = { rows, highlightRow: 2 };
  const deck = { format: 'pptx' as const, title, design: 'journal' as const };
  const slide = { title, bullets: [], table, notes: 'A & B' };
  const bytes = await createOffice({ ...deck, slides: [slide] });
  const xml = new TextDecoder().decode(
    (await readOfficeArchive(bytes)).get('ppt/slides/slide1.xml'),
  );
  expect(xml.match(/<a:tc>/g)).toHaveLength(9);
  expect(xml).toContain('F4EDE1');
  expect(
    (await processFile({ name: 'peak.pptx', bytes })).pieces.some(
      (p) => p.text === 'May' && p.at.kind === 'pptx',
    ),
  ).toBe(true);
  const result = await editOffice(bytes, { replacements: [{ find: 'A & B', replace: 'A > B' }] });
  const roundtrip = await readOffice(result.bytes, 0, undefined, { includeNotes: true });
  expect(roundtrip.blocks.some((b) => b.text === 'A > B')).toBe(true);
  expect(roundtrip.blocks.some((b) => b.text === 'A & B' && b.kind === 'speakerNote')).toBe(true);
  for (const bad of [
    { table: null },
    { table: { rows: [] } },
    { table: { rows: [rows[0], ['a']] } },
    {
      table: {
        rows: [
          ['', 'a'],
          [1, 2],
        ],
      },
    },
    {
      table: {
        rows: [
          ['x', 'a'],
          [Infinity, 2],
        ],
      },
    },
    {
      table: {
        rows: [
          ['x', 'a'],
          ['a\nb', 2],
        ],
      },
    },
    {
      table: {
        rows: [
          ['x', 'a'],
          ['局'.repeat(65), 2],
        ],
      },
    },
    { table: { rows, highlightRow: 0 } },
    { table: { rows, highlightRow: 3 } },
    { bullets: ['hi'] },
    { layout: 'opening' },
    { measures: [{ label: 'x', value: 1 }] },
    { imageAssetId: 'no' },
  ])
    await expect(
      createOffice({ ...deck, slides: [{ ...slide, ...bad } as any] }),
    ).rejects.toThrow();
});

test('a bad sheet, duplicate tab, dangerous or uncomputable expression never yields a partial workbook', async () => {
  const one = { name: 'Jan', rows: [[1]] };
  for (const options of [
    { sheets: [] },
    { sheets: [one, { ...one, name: 'JAN' }] },
    { sheets: [one], rows: [] },
    { sheets: [{ ...one, name: 'a'.repeat(32) }] },
    { sheets: [{ ...one, name: 'week/1' }] },
    { sheets: [{ ...one, formats: ['date'] }] },
    { sheets: [{ ...one, filter: true }] },
    { rows: [['\x00不可用']] },
    { rows: [[Infinity]] },
    { rows: [[null]] },
    { rows: [[{ expression: '=1/0' }]] },
    { rows: [[{ expression: '=A1+1' }]] },
    { rows: [[{ expression: '=WEBSERVICE("url")' }]] },
    { rows: [[{ expression: "='[book]x'!A1" }]] },
    {
      sheets: Array.from({ length: 11 }, (_, n) => ({
        name: String(n),
        rows: Array.from({ length: 1000 }, () => [0]),
      })),
    },
  ])
    await expect(
      createOffice({ format: 'xlsx', title: 'test', ...options } as any),
    ).rejects.toThrow();
});
