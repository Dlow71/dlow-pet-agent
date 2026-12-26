import { expect, test } from 'bun:test';
import { compareTables, difference, targets } from '../apps/desktop/src/office/comparison';
import { processFile } from '../apps/desktop/src/office/engine';
import { layoutChanges } from '../apps/desktop/src/office/layout-changes';
import { createOffice, editOffice, readOffice } from '../packages/capabilities/src/office';

test('Word paragraph anchors isolate insertion, deletion and replacement without shifting a repeated ending', async () => {
  const name = 'thesis.docx';
  const draft = (paragraphs: string[]) =>
    createOffice({ format: 'docx', title: 'First', paragraphs });
  const before = await draft([
    'Background',
    'Repeated',
    'Finding 15',
    'Unique conclusion',
    'Appendix',
    'More',
    'Repeated',
  ]);
  const after = await draft([
    'New paragraph',
    'Background',
    'Repeated',
    'Finding 16',
    'Unique conclusion',
    'More',
    'Repeated',
  ]);
  const { comparison } = await processFile({ name, bytes: after, compareWith: before });
  expect(comparison?.changes.map((r) => [r.kind, r.before, r.after])).toEqual([
    ['added', undefined, 'New paragraph'],
    ['edited', 'Finding 15', 'Finding 16'],
    ['removed', 'Appendix', undefined],
  ]);
  const { pieces } = await processFile({ name, bytes: after });
  const found = targets(comparison!.changes, pieces);
  expect(found.map((p) => p?.text)).toEqual(['New paragraph', 'Finding 16', undefined]);
  const withoutTitle = pieces.slice(1);
  expect(targets(comparison!.changes, withoutTitle)).toEqual(found);
  const withoutTarget = pieces.filter((p) => p !== found[1]);
  expect(targets(comparison!.changes, withoutTarget)[1]).toBeUndefined();
  const wrong = pieces.map((p) => (p === found[1] ? { ...p, text: 'Unrelated text' } : p));
  expect(targets(comparison!.changes, wrong)[1]).toBeUndefined();
  const restored = await processFile({
    name,
    bytes: after,
    edits: [{ selection: { ...found[1]!, editable: true, offset: 0 }, replacement: 'Finding 15' }],
  });
  expect(
    (await processFile({ name, bytes: restored.bytes!, compareWith: before })).comparison?.total,
  ).toBe(2);
  expect(difference('📝图 2📦', '📝图 3📦')).toEqual({
    prefix: '📝图 ',
    removed: '2',
    inserted: '3',
    suffix: '📦',
  });
}, 20000);

test('two workbooks separate changed inputs from dependent formula values at the same sheet address', async () => {
  const name = 'data.xlsx';
  const initial = await createOffice({
    format: 'xlsx',
    title: 'Data',
    rows: [
      [1, 2, 0],
      [1, 4, 0],
    ],
  });
  const before = (
    await editOffice(initial, { cells: [{ cell: 'C1', sheet: 'Sheet1', expression: '=A1+B1' }] })
  ).bytes;
  const after = (await editOffice(before, { cells: [{ cell: 'B1', sheet: 'Sheet1', value: 5 }] }))
    .bytes;
  const diff = (await processFile({ name, bytes: after, compareWith: before })).comparison!;
  expect(diff.total).toBe(2);
  expect(diff.changes[0]).toMatchObject({
    label: 'Sheet1!B1',
    kind: 'edited',
    before: '2',
    after: '5',
  });
  expect(diff.changes[1]).toMatchObject({
    label: 'Sheet1!C1',
    kind: 'result',
    before: '=A1+B1',
    previousResult: '3',
    result: '6',
  });
}, 20000);

test('an edited PowerPoint title does not create differences for an identical note or a duplicate title on another slide', async () => {
  const name = 'slides.pptx';
  const before = await createOffice({
    format: 'pptx',
    title: 'Defense',
    slides: [
      { title: 'Title', bullets: ['one'], notes: 'Private' },
      { title: 'Title', bullets: ['two'], notes: 'Other' },
    ],
  });
  const after = (
    await editOffice(before, {
      replacements: [{ find: 'Title', replace: 'Result', part: 'ppt/slides/slide2.xml' }],
    })
  ).bytes;
  const diff = (await processFile({ name, bytes: after, compareWith: before })).comparison!;
  expect(diff.total).toBe(1);
  expect(diff.changes[0]).toMatchObject({ kind: 'edited', before: 'Title', after: 'Result' });
  expect(diff.changes[0].label).toContain('P2');
}, 20000);

test('large comparisons stay bounded and count all differences', () => {
  const table = (n: number) =>
    new Map(
      Array.from({ length: 6002 }, (_, i) => [
        String(i),
        [{ label: String(i), text: String(n + i) }],
      ]),
    );
  const result = compareTables(table(2), table(3));
  expect(result.total).toBe(6002);
  expect(result.truncated).toBe(true);
  expect(result.changes.length).toBe(5000);
});

test('Word format-only changes can be inspected without synthesizing text edits or targeting a duplicate', async () => {
  const name = 'thesis.docx';
  const before = await createOffice({
    format: 'docx',
    title: 'Study',
    paragraphs: ['Same passage', 'Same passage'],
  });
  const { layoutId } = await readOffice(before, 0, undefined, { layout: true });
  const next = await editOffice(before, {
    formatting: {
      layoutId: layoutId as string,
      groups: [{ paragraphs: [2], set: { sizePt: 12, firstLineChars: 2, lineExactPt: 21 } }],
    },
  });
  const { comparison } = await processFile({ name, bytes: next.bytes, compareWith: before });
  expect(comparison!.total).toBe(1);
  const change = comparison!.changes[0];
  expect(change).toMatchObject({
    before: 'Same passage',
    after: 'Same passage',
    kind: 'formatted',
    bodyIndex: 2,
  });
  expect(change.formatting?.map((c) => c.key)).toContain('lineExactPt');
  const { pieces } = await processFile({ name, bytes: next.bytes });
  expect(targets([change], pieces)[0]?.sourceParagraph).toBe(3);
  const missing = pieces.filter((p) => p.sourceParagraph !== 3);
  expect(targets([change], missing)).toEqual([undefined]);
  const rebased = pieces.filter((p) => p.sourceParagraph !== 1);
  expect(targets([{ ...change, bodyIndex: 1 }], rebased)[0]?.sourceParagraph).toBe(2);
  const result = layoutChanges(
    [
      { key: 'lineExactPt', before: 21 },
      { key: 'lineMultiple', after: 1.5 },
      { key: 'sizePt', before: null, after: 12 },
    ],
    (s) => s,
  );
  expect(result).toEqual([
    { label: 'Line spacing', before: 'Exactly 21 pt', after: '1.5×' },
    { label: 'Font size', before: 'Mixed formatting', after: '12 pt' },
  ]);
});
