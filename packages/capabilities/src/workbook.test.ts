import { expect, test } from 'bun:test';
import ExcelJS from 'exceljs';
import { zipSync } from 'fflate';
import {
  createOffice,
  editOffice,
  readOffice,
  readOfficeArchive,
  type ReviewCache,
} from './office';

async function bookFixture() {
  const book = new ExcelJS.Workbook();
  const first = book.addWorksheet('Visits');
  const second = book.addWorksheet('Summary');
  first.addRows([
    ['Group', 'Before', 'After', 'Change'],
    ['Trial', 6000, 7200],
    ['Control', 5400, 5700],
  ]);
  first.mergeCells('A6:B6');
  first.getCell('A6').value = 'Notes';
  first.getCell('D2').value = { formula: 'C2-B2', result: 999 };
  first.getCell('D3').value = { formula: 'C3-B3', result: 300 };
  first.getCell('D2').numFmt = '#,##0';
  second.getCell('A1').value = { formula: 'SUM(Visits!C2:C3)', result: 12900 };
  second.getCell('B1').value = { formula: '(Visits!D2-Visits!D3)/6', result: 100 };
  return Buffer.from(await book.xlsx.writeBuffer());
}
function values(data: Record<string, unknown>, sheet: string, address: string) {
  return (data.blocks as any[]).find((block) => block.sheet === sheet && block.cell === address);
}
test('stored and locally recomputed XLSX readings never share a stale index or mutate source bytes', async () => {
  const bytes = await bookFixture();
  const before = Buffer.from(bytes);
  const cache: ReviewCache = {};
  const stored = await readOffice(bytes, 0, cache);
  expect(values(stored, 'Visits', 'D2')).toMatchObject({
    value: 999,
    formula: 'C2-B2',
    calculation: 'stored',
  });
  const local = await readOffice(bytes, 0, cache, { recalculate: true });
  expect(values(local, 'Visits', 'D2')).toMatchObject({
    value: 1200,
    savedValue: 999,
    calculation: 'local',
  });
  expect(values(local, 'Summary', 'B1')).toMatchObject({
    value: 150,
    savedValue: 100,
    calculation: 'local',
  });
  expect(await readOffice(bytes, 0, cache)).toEqual(stored);
  expect(bytes).toEqual(before);
});

test('ExcelJS sees new formula caches across sheets, original styles, literal strings and the expanded range', async () => {
  const bytes = await bookFixture();
  const result = await editOffice(bytes, {
    cells: [
      { sheet: 'Visits', cell: 'C2', value: 7400 },
      { sheet: 'Visits', cell: 'E2', expression: '=ROUND(D2/B2,4)' },
      { sheet: 'Visits', cell: 'E3', value: '=A2 * 100' },
      { sheet: 'Visits', cell: 'F2', expression: '=C2>B2' },
      { sheet: 'Summary', cell: 'B2', expression: '=IF(A1>13000,"Yes","No")' },
      { sheet: 'Visits', cell: 'C4', formula: { function: 'SUM', range: 'C2:C3' } },
    ],
  });
  expect(result.changes).toBe(6);
  expect(result.recalculated).toBe(8);
  const check = new ExcelJS.Workbook();
  await check.xlsx.load(Buffer.from(result.bytes));
  const first = check.getWorksheet('Visits')!,
    second = check.getWorksheet('Summary')!;
  expect(first.getCell('C4').value).toEqual({ formula: 'SUM(C2:C3)', result: 13100 });
  expect(first.getCell('D2').value).toEqual({ formula: 'C2-B2', result: 1400 });
  expect(first.getCell('D2').numFmt).toBe('#,##0');
  expect(first.getCell('E2').value).toEqual({ formula: 'ROUND(D2/B2,4)', result: 0.2333 });
  expect(first.getCell('E3').value).toBe('=A2 * 100');
  expect(first.getCell('F2').value).toEqual({ formula: 'C2>B2', result: true });
  expect(second.getCell('A1').value).toEqual({ formula: 'SUM(Visits!C2:C3)', result: 13100 });
  expect(second.getCell('B1').result as number).toBeCloseTo(1100 / 6, 8);
  expect(second.getCell('B2').result).toBe('Yes');
  const parts = await readOfficeArchive(result.bytes);
  expect(Buffer.from(parts.get('xl/worksheets/sheet1.xml')!).toString()).toContain('ref="A1:F6"');
  expect((await readOfficeArchive(bytes)).get('xl/styles.xml')).toEqual(parts.get('xl/styles.xml'));
});

test('duplicate caches, protected sheets, conflicting batch locations and unverifiable formulas stop the edit', async () => {
  const bytes = await bookFixture();
  const parts = await readOfficeArchive(bytes);
  const part = 'xl/worksheets/sheet1.xml',
    xml = Buffer.from(parts.get(part)!).toString('utf8');
  parts.set(part, Buffer.from(xml.replace('<v>999</v>', '<v>999</v><v>1200</v>')));
  await expect(readOffice(zipSync(Object.fromEntries(parts)))).rejects.toThrow('Conflicting');
  parts.set(
    part,
    Buffer.from(xml.replace('</worksheet>', '<sheetProtection sheet="1"/></worksheet>')),
  );
  const protectedBytes = zipSync(Object.fromEntries(parts));
  expect((await readOffice(protectedBytes)).reviewOnly).toBe(true);
  const edit = { sheet: 'Visits', cell: 'C2', value: 1 };
  await expect(editOffice(protectedBytes, { cells: [edit] })).rejects.toThrow('read-only');
  await expect(editOffice(bytes, { cells: [edit, edit] })).rejects.toThrow('one edit per cell');
  await expect(editOffice(bytes, { cells: [{ ...edit, cell: 'B6' }] })).rejects.toThrow('merged');
  for (const expression of ['=WEBSERVICE("x")', "='[Book]Sheet'!C1", '=A1+', '=C2+1']) {
    await expect(
      editOffice(bytes, { cells: [{ sheet: 'Visits', cell: 'C2', expression }] }),
    ).rejects.toThrow();
  }
  parts.set(part, Buffer.from(xml.replace('<f>C2-B2</f>', '<f>UNKNOWNFUNC(C2)</f>')));
  await expect(editOffice(zipSync(Object.fromEntries(parts)), { cells: [edit] })).rejects.toThrow(
    'verify',
  );
});

test('a large out-of-order batch keeps row and column positions', async () => {
  const original = await createOffice({
    format: 'xlsx',
    title: 'Test',
    rows: [['sample', 'value']],
  });
  const cells = Array.from({ length: 500 }, (_, i) => [
    { sheet: 'Sheet1', cell: 'A' + (i + 2), value: 'r' + i },
    { sheet: 'Sheet1', cell: 'B' + (i + 2), value: i * 3 },
  ])
    .flat()
    .reverse();
  const result = await editOffice(original, { cells });
  expect(result.changes).toBe(1000);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(result.bytes));
  const sheet = book.getWorksheet('Sheet1')!;
  expect(sheet.rowCount).toBe(501);
  expect(sheet.getCell('A2').value).toBe('r0');
  expect(sheet.getCell('B501').value).toBe(1497);
  expect(sheet.getCell('B203').value).toBe(603);
});

test('cached chart data tracks literal, calculated and escaped category edits, and flags gaps', async () => {
  const parts = await readOfficeArchive(await bookFixture());
  const path = 'xl/charts/chart1.xml';
  const series = (kind: 'str' | 'num', column: string, a: string, b?: string) => {
    const point = (i: number, text: string) =>
      '<c:pt idx="' + i + '"><c:v>' + text + '</c:v></c:pt>';
    return (
      '<c:' +
      kind +
      'Ref><c:f>Visits!$' +
      column +
      '$2:$' +
      column +
      '$3</c:f><c:' +
      kind +
      'Cache><c:ptCount val="2"/>' +
      point(0, a) +
      (b ? point(1, b) : '') +
      '</c:' +
      kind +
      'Cache></c:' +
      kind +
      'Ref>'
    );
  };
  const chart = (group: string, count: string, delta: string, complete: boolean) =>
    '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:cat>' +
    series('str', 'A', group, 'Control') +
    '</c:cat><c:val>' +
    series('num', 'C', count, '5700') +
    '</c:val></c:ser><c:ser><c:val>' +
    series('num', 'D', delta, complete ? '300' : undefined) +
    '</c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>';
  for (const complete of [true, false]) {
    parts.set(path, Buffer.from(chart('Trial', '7200', '999', complete)));
    const result = await editOffice(zipSync(Object.fromEntries(parts)), {
      cells: [
        { sheet: 'Visits', cell: 'C2', value: 7400 },
        { sheet: 'Visits', cell: 'A2', value: 'A & <B>' },
      ],
    });
    expect(result.chartUpdates).toBe(3);
    expect(result.chartReview ?? false).toBe(!complete);
    const saved = await readOfficeArchive(result.bytes);
    expect(Buffer.from(saved.get(path)!).toString('utf8')).toBe(
      chart('A &amp; &lt;B&gt;', '7400', '1400', complete),
    );
    expect(saved.get('xl/styles.xml')).toEqual(parts.get('xl/styles.xml'));
  }
});

test('absent numeric formula caches stay unknown and implicit cells follow their explicit neighbour', async () => {
  const parts = await readOfficeArchive(await bookFixture());
  const path = 'xl/worksheets/sheet1.xml';
  const xml = Buffer.from(parts.get(path)!).toString('utf8');
  const source = xml.replace('<v>999</v>', '<v/>').replace('<c r="C2"', '<c');
  expect(source).not.toContain('r="C2"');
  parts.set(path, Buffer.from(source));
  const output = await readOffice(zipSync(Object.fromEntries(parts)));
  expect(values(output, 'Visits', 'C2').value).toBe(7200);
  expect(values(output, 'Visits', 'D2')).toMatchObject({
    formula: 'C2-B2',
    value: null,
    calculation: 'missing',
  });
  for (const address of ['XFE2', 'Z1048577', 'B2']) {
    parts.set(path, Buffer.from(xml.replace('r="C2"', 'r="' + address + '"')));
    await expect(readOfficeArchive(zipSync(Object.fromEntries(parts)))).rejects.toThrow(
      'Conflicting',
    );
  }
});
