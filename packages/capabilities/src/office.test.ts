import { expect, test } from 'bun:test';
import { Document, Paragraph, TextRun, Packer } from 'docx';
import { DOMParser } from '@xmldom/xmldom';
import { zipSync } from 'fflate';
import { createOffice, editOffice, readOffice, readOfficeArchive } from './office';

test('Word replacement spans styled runs and leaves the original and its paragraph formatting intact', async () => {
  const original = await Packer.toBuffer(
    new Document({
      sections: [
        {
          children: [
            new Paragraph({
              children: [
                new TextRun('Start '),
                new TextRun({ text: 'AL', bold: true }),
                new TextRun({ text: 'PHA', italics: true }),
                new TextRun(' end'),
              ],
            }),
            new Paragraph('ALPHA again'),
          ],
        },
      ],
    }),
  );
  const edited = await editOffice(original, {
    replacements: [{ find: 'ALPHA', replace: 'BETA', all: true }],
  });
  expect(edited.changes).toBe(2);
  expect(JSON.stringify(await readOffice(original))).toContain('Start ALPHA end');
  const result = await readOffice(edited.bytes);
  expect(JSON.stringify(result)).toContain('Start BETA end');
  expect(JSON.stringify(result)).toContain('BETA again');
  const xml = Buffer.from(
    (await readOfficeArchive(edited.bytes)).get('word/document.xml')!,
  ).toString();
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const runs = Array.from(
    document.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
      'r',
    ),
  );
  const bold = runs.find((run) => run.textContent === 'BETA');
  expect(
    bold?.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
      'b',
    ).length,
  ).toBe(1);
});

test('Excel edits retain unrelated cells and styles, and write formulas for recalculation', async () => {
  const original = await createOffice({
    format: 'xlsx',
    title: 'Report',
    sheetName: 'Data',
    rows: [
      ['Item', 'Amount'],
      ['A', 7],
      ['B', 11],
    ],
  });
  const edited = await editOffice(original, {
    cells: [
      { sheet: 'Data', cell: 'B2', value: 9 },
      { sheet: 'Data', cell: 'B4', formula: { function: 'SUM', range: 'B2:B3' } },
    ],
  });
  const blocks = (await readOffice(edited.bytes)).blocks as Record<string, unknown>[];
  expect(blocks.find((cell) => cell.cell === 'B2')?.value).toBe(9);
  expect(blocks.find((cell) => cell.cell === 'B3')?.value).toBe(11);
  expect(blocks.find((cell) => cell.cell === 'B4')?.formula).toBe('SUM(B2:B3)');
  const before = await readOfficeArchive(original),
    after = await readOfficeArchive(edited.bytes);
  expect(after.get('xl/styles.xml')).toEqual(before.get('xl/styles.xml'));
  expect(JSON.stringify(await readOffice(original))).toContain('"value":7');
  await expect(
    editOffice(original, {
      cells: [
        { sheet: 'Data', cell: 'A1', formula: { function: 'WEBSERVICE' as 'SUM', range: 'A1:A2' } },
      ],
    }),
  ).rejects.toThrow('Only local');
});

test('PowerPoint outputs are real editable slides and text edits preserve themes and layouts', async () => {
  const original = await createOffice({
    format: 'pptx',
    title: 'Plan',
    slides: [
      { title: 'ALPHA plan', bullets: ['First item', 'Second item'] },
      { title: 'Keep this slide', bullets: ['Unchanged'] },
    ],
  });
  const edited = await editOffice(original, { replacements: [{ find: 'ALPHA', replace: 'BETA' }] });
  const result = JSON.stringify(await readOffice(edited.bytes));
  expect(result).toContain('BETA plan');
  expect(result).toContain('Keep this slide');
  const before = await readOfficeArchive(original),
    after = await readOfficeArchive(edited.bytes);
  for (const [name, bytes] of before) {
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(name)) expect(after.get(name)).toEqual(bytes);
  }
});

test('unsafe archives and XML entities are rejected instead of being presented as parsed documents', async () => {
  const valid = await createOffice({ format: 'docx', title: 'Safe', paragraphs: ['Text'] });
  const parts = await readOfficeArchive(valid);
  parts.set(
    'word/document.xml',
    Buffer.from(
      '<!DOCTYPE document [<!ENTITY data SYSTEM "file:///private/secret">]><document>&data;</document>',
    ),
  );
  await expect(readOffice(zipSync(Object.fromEntries(parts)))).rejects.toThrow('External entities');
  const oversized = zipSync({
    '[Content_Types].xml': Buffer.from('<Types/>'),
    'word/document.xml': new Uint8Array(8 * 1024 * 1024 + 1),
  });
  await expect(readOfficeArchive(oversized)).rejects.toThrow('too large');
});
