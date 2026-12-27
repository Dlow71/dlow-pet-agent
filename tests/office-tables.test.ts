import { expect, test } from 'bun:test';
import { createRequire } from 'node:module';
import { createOffice, readOfficeArchive } from '../packages/capabilities/src/office';
import { wordTables } from '../packages/capabilities/src/word-tables';
import { createDefense } from '../packages/capabilities/src/defense';
import { chartFromRows, chartStyle } from '../packages/contracts/src/slide-chart';
import { links } from '../packages/capabilities/src/presentation-xml';
import { selectSheetCells, type Piece } from '../apps/desktop/src/office/document';
import { defenseAnswer } from '../packages/contracts/src/defense';
import { defenseTables, validSlideTable } from '../packages/contracts/src/slide-table';
import { processFile } from '../apps/desktop/src/office/engine';
import { cleanSlide, inspectSlide, splitNotes } from '../apps/desktop/src/office/defense-draft';
import {
  checkChart,
  selectedRange,
  chooseWordTable,
  pastedTable,
  placedTable,
  selectedTable,
  toggleCell,
} from '../apps/desktop/src/office/slide-tables';

const { zipSync } = createRequire(
  new URL('../packages/capabilities/package.json', import.meta.url),
)('fflate');
const name = '同一组数据.docx';
const sample = [
  ['时段', '总量', '内部标记', '频率'],
  ['03', '8,174', '不在演示稿中', '11.73'],
  ['04', '4,428', '标签', '6.35'],
  ['05', '5,001', '内测', '7.10'],
];
const page = {
  title: '什么时候有记录？',
  takeaway: '',
  points: [],
  sources: [1],
  notes: '说明记录条件',
};
const asText = (v?: Uint8Array) => new TextDecoder().decode(v);

test('Word to editable PowerPoint transfers only chosen cells, with provenance and the correct highlighted row', async () => {
  const bytes = await createOffice({
    format: 'docx',
    title: '一张表',
    blocks: [{ kind: 'table', caption: '表 2-1　各时段', rows: sample }],
  });
  const original = bytes.slice();
  const got = await processFile({ name, bytes, tables: true });
  expect(got.pieces).toEqual([]);
  const origin = got.tables!.items[0];
  expect(origin.rows).toEqual(sample);
  expect(origin.caption).toBe('表 2-1　各时段');
  expect(origin.paragraph).toBeGreaterThan(1);
  await expect(processFile({ name, bytes, tables: true, reviewOnly: true })).rejects.toThrow();
  await expect(processFile({ name: 'data.pptx', bytes, tables: true })).rejects.toThrow();

  const first = chooseWordTable(origin, name);
  const subset = toggleCell(toggleCell({ ...first, highlight: 3 }, 'rows', 2), 'columns', 2);
  const attachment = placedTable(subset, 0, true);
  expect(attachment.rows).toEqual([
    ['时段', '总量', '频率'],
    ['03', '8,174', '11.73'],
    ['05', '5,001', '7.10'],
  ]);
  expect(attachment.highlightRow).toBe(2);
  expect(toggleCell(subset, 'rows', 3).highlight).toBeUndefined();
  const clean = defenseTables([{ ...attachment, extra: sample }], 1);
  expect(clean).toEqual([attachment]);
  expect(JSON.stringify(clean)).not.toContain('内部标记');
  const result = inspectSlide({ ...page, table: subset }, 'journal', 0, 1, true);
  expect(result.problem).toBeUndefined();
  const claim = cleanSlide({ ...page, caption: '单位为次', table: subset }, true);
  expect(claim.caption).toBe('表 2-1（节选）　·　单位为次');
  expect(cleanSlide({ ...page, table: first }, true).caption).toBe('表 2-1');
  expect(
    result.plan!.elements.some(
      (e) => e.kind === 'text' && e.role === 'caption' && e.text.includes('表 2-1（节选）'),
    ),
  ).toBe(true);
  const grid = result.plan!.elements.find((e) => e.kind === 'table')!;
  expect(grid.rows[2].bold).toBe(true);
  expect(grid.rows[1].bold).toBe(false);
  expect(grid.rows.map((r) => r.cells)).toEqual(attachment.rows);
  expect(grid.widths.reduce((a, b) => a + b, 0)).toBeCloseTo(grid.w, 6);
  const split = splitNotes({ ...page, table: subset, notes: '带有数据的长讲稿。'.repeat(162) })!;
  expect(split[0].table).toEqual(subset);
  expect(split[1]).not.toHaveProperty('table');

  const model = defenseAnswer(
    JSON.stringify({ slides: [{ ...page, table: first, tables: [attachment] }] }),
    1,
  );
  expect(model).toEqual([page]);
  const generated = await createDefense(model, ['正文'], true, 'journal', [], clean);
  const parts = await readOfficeArchive(generated);
  const xml = asText(parts.get('ppt/slides/slide1.xml'));
  const notes = asText(parts.get('ppt/notesSlides/notesSlide1.xml'));
  expect(xml).toContain('<a:tbl>');
  for (const value of attachment.rows.flat()) expect(xml).toContain('>' + value + '<');
  for (const value of ['不在演示稿中', '内部标记', '6.35', '4,428', '内测'])
    expect(xml + notes).not.toContain(value);
  for (const value of [
    name,
    origin.caption,
    '¶ ' + origin.paragraph,
    '数据行 1, 3 / 3',
    '列 1, 2, 4 / 4',
  ])
    expect(notes).toContain(value);
  expect(bytes).toEqual(original);
});

test('simple Word table reader skips revisions, hidden digits, unsafe styles, fields and irregular grids', () => {
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const make = (value: string, tc = '', styles = '') => {
    const cell = (s: string) => `<w:tc>${tc}<w:p>${s}</w:p></w:tc>`;
    const span = (s: string) => `<w:r><w:t>${s}</w:t></w:r>`;
    const doc = `<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tr>${cell(span('Header A'))}${cell(span('Header B'))}</w:tr><w:tr>${cell(value)}${cell(span('12'))}</w:tr></w:tbl></w:body></w:document>`;
    return wordTables(
      zipSync({
        'word/document.xml': new TextEncoder().encode(doc),
        'word/styles.xml': new TextEncoder().encode(
          `<w:styles xmlns:w="${ns}">${styles}</w:styles>`,
        ),
      }),
    );
  };
  const plain = '<w:r><w:t>0</w:t></w:r>';
  expect(make(plain + plain).items[0].rows[1][0]).toBe('00');
  for (const mark of [
    '<w:vanish/>',
    '<w:webHidden/>',
    '<w:vertAlign w:val="superscript"/>',
    '<w:ins/>',
    '<w:del/>',
    '<w:moveFrom/>',
    '<w:fldChar w:fldCharType="begin"/>',
    '<w:br/>',
    '<w:drawing/>',
    '<w:tbl/>',
  ]) {
    expect(make(plain + mark)).toEqual({ items: [], skipped: true });
  }
  for (const prop of ['<w:gridSpan w:val="2"/>', '<w:vMerge/>', '<w:hMerge/>'])
    expect(make(plain, `<w:tcPr>${prop}</w:tcPr>`).items).toHaveLength(0);
  const styles =
    '<w:style w:styleId="A"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:styleId="B"><w:basedOn w:val="A"/></w:style>';
  expect(
    make('<w:r><w:rPr><w:rStyle w:val="B"/></w:rPr><w:t>2</w:t></w:r>', '', styles).items,
  ).toHaveLength(0);
});

test('pasting a range preserves exact strings, forces explicit subsets and never interprets formula-like values', async () => {
  const cells = pastedTable(
    '编号\t显示值\t备注\r\n001\t+4.80%\t"A ""quote"""\r\n002\t=1+1\tA & B\r\n',
  )!;
  expect(cells.data[1]).toEqual(['001', '+4.80%', 'A "quote"']);
  const t = placedTable({ ...cells, source: 'Sheet 3!A1:C3' }, 0, false);
  expect(t.source).toContain('Sheet 3!A1:C3');
  const doc = await readOfficeArchive(
    await createDefense([page], ['Test'], false, 'academic', [], [t]),
  );
  const xml = asText(doc.get('ppt/slides/slide1.xml'));
  expect(xml).toContain('>=1+1<');
  expect(xml).toContain('>001<');
  expect(xml).toContain('A &amp; B');
  for (const value of [
    'a\tb',
    'a\t\n1\t2',
    'a\tb\n1\t2\n3',
    'a\tb\n1\t"2\n3\t4"',
    'a\tb\n1\t2\0',
    'a\tb\n1\t2\n'.repeat(90),
  ])
    expect(pastedTable(value)).toBeUndefined();
  let big = pastedTable('a\tb\tc\td\te\tf\tg\n' + '0\t1\t2\t3\t4\t5\t6\n'.repeat(10))!;
  expect(big.columns).toEqual([]);
  expect(big.rows).toEqual([]);
  expect(inspectSlide({ ...page, table: big }, 'academic', 0, 1, false).problem).toBeTruthy();
  for (let i = 9; i > 0; i--) big = toggleCell(big, 'rows', i);
  for (let i = 6; i >= 0; i--) big = toggleCell(big, 'columns', i);
  expect(big.rows).toEqual([3, 4, 5, 6, 7, 8, 9]);
  expect(big.columns).toEqual([1, 2, 3, 4, 5, 6]);
  expect(validSlideTable(selectedTable(big))).toBe(true);
  expect(
    inspectSlide({ ...page, table: big, points: ['Detail'] }, 'brief', 0, 1, true).problem,
  ).toBeTruthy();
});

test('table sidecars validate bounds, strings and placement independently of the model outline', async () => {
  const data = { index: 0, source: 'Table', rows: sample };
  for (const invalid of [
    null,
    1,
    '',
    {},
    [{}],
    [null],
    [data, data],
    [{ ...data, source: 'x\nx' }],
    [{ ...data, index: -1 }],
    [{ ...data, index: 1 }],
    [{ ...data, highlightRow: 4 }],
    [
      {
        ...data,
        rows: [
          ['A', 'B'],
          ['a', NaN],
        ],
      },
    ],
    [
      {
        ...data,
        rows: [
          ['', 'B'],
          ['a', 'b'],
        ],
      },
    ],
    [{ ...data, rows: [['A', 'B'], new Array(2)] }],
    [
      {
        ...data,
        rows: [
          ['A', 'B'],
          ['a', 'x'.repeat(81)],
        ],
      },
    ],
  ]) {
    expect(() => defenseTables(invalid, 1)).toThrow();
  }
  await expect(
    createDefense([{ ...page, points: ['Unsaved'] }], ['paper'], true, 'journal', [], [data]),
  ).rejects.toThrow();
});

test('hidden sheets and margins are excluded before turning a selection into a slide', async () => {
  const { Workbook } = createRequire(
    new URL('../packages/capabilities/package.json', import.meta.url),
  )('exceljs');
  const file = new Workbook();
  const table = file.addWorksheet('公开');
  table.addRows([
    ['时间', '样本', '内部'],
    ['周一', 3, '不导出'],
    ['周二', 4, '不导出'],
    ['未核', 22, '不导出'],
  ]);
  table.getColumn(3).hidden = true;
  table.getRow(4).hidden = true;
  const extra = file.addWorksheet('底表');
  extra.addRow(['未发布']);
  extra.state = 'veryHidden';
  const name = '记录.xlsx';
  const { pieces } = await processFile({
    name,
    bytes: new Uint8Array(await file.xlsx.writeBuffer()),
  });
  const keys = ['0!A1', '0!B1', '0!A2', '0!B2', '0!A3', '0!B3'];
  expect(pieces.map((p) => p.key)).toEqual(keys);
  expect(selectedRange(name, selectSheetCells(pieces, new Set(keys)), pieces)?.table.data).toEqual([
    ['时间', '样本'],
    ['周一', '3'],
    ['周二', '4'],
  ]);
  for (const margin of [
    ['0!A4', '0!B4'],
    ['0!C1', '0!C2', '0!C3'],
  ]) {
    expect(
      selectedRange(name, selectSheetCells(pieces, new Set([...keys, ...margin])), pieces),
    ).toBeUndefined();
  }
});

test('a selection in Excel yields a single bounded source with its displayed results. No formulas or omitted cells are copied', async () => {
  const pieces: Piece[] = ['类别', '均值', '甲', '=1/3', '乙', '=1/2'].map((text, i) => {
    const cell = ['AA4', 'AB4', 'AA5', 'AB5', 'AA6', 'AB6'][i];
    return {
      key: '0!' + cell,
      label: '结果!' + cell,
      text,
      at: {
        kind: 'xlsx',
        cell,
        formula: text.startsWith('='),
        sheet: 'first',
        tab: 0,
        error: false,
      },
      ...(i === 3 ? { display: '0.33' } : i === 5 ? { display: '0.50' } : {}),
    };
  });
  const keys = pieces.map((p) => p.key);
  const scope = selectSheetCells(pieces, new Set(keys)).reverse();
  const incomplete = selectSheetCells(pieces, new Set([...keys, '0!AC4', '0!AC5', '0!AC6']));
  expect(incomplete).toHaveLength(6);
  expect(selectedRange(name, incomplete, pieces)).toBeUndefined();
  // A whole hidden last row leaves a smaller rectangle that would otherwise look complete.
  const visible = pieces.slice(0, -2);
  expect(selectedRange(name, selectSheetCells(visible, new Set(keys)), visible)).toBeUndefined();
  const range = selectedRange('结果汇总.xlsx', scope, pieces)!;
  expect(range.source.label).toBe('结果!AA4:AB6');
  expect(range.source.text).not.toContain('=');
  expect(range.table.data).toEqual([
    ['类别', '均值'],
    ['甲', '0.33'],
    ['乙', '0.50'],
  ]);
  expect(selectedRange(name, scope.slice(1), pieces)).toBeUndefined();
  expect(selectedRange(name, scope, pieces.slice(2))).toBeUndefined();
  expect(
    selectedRange(
      name,
      scope,
      pieces.map((p, i) => (i === 5 ? { ...p, display: undefined } : p)),
    ),
  ).toBeUndefined();
  expect(
    selectedRange(
      name,
      scope.map((s, i) => (i === 2 ? { ...s, styleOnly: true } : s)),
      pieces,
    ),
  ).toBeUndefined();
  expect(
    selectedRange(
      name,
      scope.map((s, i) => (i === 1 ? { ...s, offset: 2 } : s)),
      pieces,
    ),
  ).toBeUndefined();
  expect(
    selectedRange(
      name,
      scope,
      pieces.map((p) => ({ ...p, readOnly: true })),
    ),
  ).toBeUndefined();
  const chart = checkChart({ ...range.table, chart: 'column' })!.chart!;
  expect(chart.series[0].values).toEqual([0.33, 0.5]);
  const silent = { ...page, notes: '' };
  expect(() => defenseAnswer(JSON.stringify({ slides: [silent] }), 1)).toThrow();
  expect(
    inspectSlide({ ...silent, table: range.table }, 'academic', 0, 1, true).problem,
  ).toBeUndefined();
  const bytes = await createDefense(
    [silent],
    [range.source.label],
    true,
    'academic',
    [],
    [placedTable({ ...range.table, chart: 'column' }, 0, true)],
  );
  const parts = await readOfficeArchive(bytes);
  const notes = asText(parts.get('ppt/notesSlides/notesSlide1.xml'));
  expect(notes).toContain('对应资料');
  expect(notes).toContain('图表数据');
  expect(notes).toContain('结果!AA4:AB6');
  expect(notes).not.toContain('=1/3');
});

test('native charts treat percentage values as fractions, keep leading zeros, real zeros and original series order', async () => {
  const table = pastedTable(
    '钟点\t相对差\t对比组\n03\t4.88%\t0.00%\n04\t4.88％\t−1.20%\n08\t0.55%\t2.22%',
  )!;
  const chart = { ...table, chart: 'bar' as const };
  const data = checkChart(chart)!.chart!;
  expect(data.labels).toEqual(['03', '04', '08']);
  expect(data.series[0].values).toEqual([0.0488, 0.0488, 0.0055]);
  expect(data.series[1].values).toEqual([0, -0.012, 0.0222]);
  expect(data.percentDigits).toBe(2);
  expect(chartStyle(data, 800).dataFormat).toBe('0.00%');
  const proof = inspectSlide({ ...page, table: chart }, 'brief', 0, 1, true);
  expect(proof.plot?.chart).toEqual(data);
  expect(proof.plan?.intent).toBe('chart');
  const file = await createDefense(
    [page],
    ['实验'],
    true,
    'brief',
    [],
    [placedTable(chart, 0, true)],
  );
  const parts = await readOfficeArchive(file);
  const part = [...links(parts, 'ppt/slides/slide1.xml', 'chart').values()][0];
  const cache = asText(parts.get(part));
  expect(cache).toContain('0.00%');
  expect(cache).toContain('>0.0488<');
  expect(cache).toContain('>-0.012<');
  expect(cache).toContain('>03<');
  expect(cache).toContain('maxMin');
  expect(asText(parts.get('ppt/notesSlides/notesSlide1.xml'))).toContain('图表数据');
  expect([...links(parts, part, 'package').values()]).toHaveLength(1);
});

test('only explicit, unambiguous data become chart values. Switching to a table never truncates a 24-hour series', async () => {
  const lines = [
    '时段\t次数',
    ...Array.from(
      { length: 24 },
      (_, n) => String(n).padStart(2, '0') + '\t' + (n === 2 ? '1,234' : String(n)),
    ),
  ];
  const source = pastedTable(lines.join('\n'))!;
  const full = {
    ...source,
    chart: 'line' as const,
    rows: Array.from({ length: 24 }, (_, i) => i + 1),
  };
  const data = placedTable(full, 0, true);
  expect(data.source).toContain('1–24');
  expect(data.rows).toHaveLength(25);
  expect(checkChart(full)!.chart?.series[0].values[2]).toBe(1234);
  expect(defenseTables([data], 1)).toEqual([data]);
  expect(() => defenseTables([{ ...data, chart: undefined }], 1)).toThrow();
  expect(
    inspectSlide({ ...page, table: { ...full, chart: undefined } }, 'brief', 0, 1, true).problem,
  ).toBeTruthy();
  const bytes = await createDefense([page], ['附录 A'], true, 'journal', [], [data]);
  const parts = await readOfficeArchive(bytes);
  const part = [...links(parts, 'ppt/slides/slide1.xml', 'chart').values()][0];
  const cache = asText(parts.get(part));
  expect(cache).toContain('>00<');
  expect(cache).toContain('>23<');
  expect(cache).toContain('>1234<');
  for (const v of [
    '',
    '2,2',
    '1,23,4',
    '2%',
    '1/2',
    '1234567890123456',
    '---',
    'N/A',
    '0.00000003',
    '=SUM(A1:A3)',
  ]) {
    const rows = [
      ['月份', '用量'],
      ['1', '2'],
      ['2', v],
    ];
    expect(chartFromRows(rows, 'bar')).toMatchObject({ r: 2, c: 1 });
    expect(() => defenseTables([{ ...data, rows }], 1)).toThrow();
  }
  expect(
    chartFromRows(
      [
        ['Month', 'Amount'],
        ['A', 1],
        ['A', 2],
      ],
      'line',
    ),
  ).toMatchObject({ r: 2, c: 0 });
  expect(
    chartFromRows(
      [
        ['月', '量', '量'],
        ['一', 1, 2],
        ['二', 3, 4],
      ],
      'line',
    ),
  ).toMatchObject({ r: 0, c: 2 });
  expect(
    chartFromRows(
      [
        ['月', '量'],
        ['一', ' '.repeat(80) + '1'],
        ['二', 2],
      ],
      'bar',
    ),
  ).toMatchObject({ r: 1, c: 1 });
});
