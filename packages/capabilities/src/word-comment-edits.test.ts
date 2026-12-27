import { expect, test } from 'bun:test';
import { zipSync } from 'fflate';
import { marked, replacement, reviewedWord } from '../test/review-documents';
import { editOffice, readOfficeArchive, readFeedback, type TextReplacement } from './office';
import { inspectWord } from './word-feedback';

const change = { commentId: 'c-7', find: marked, replace: replacement };
const rev = async (source: Uint8Array) => (await readFeedback(source, 'docx')).reviewId!;
async function fixture(
  body: (document: string) => string,
  mode: Parameters<typeof reviewedWord>[0] = 'normal',
) {
  const parts = await readOfficeArchive(await reviewedWord(mode));
  const before = Buffer.from(parts.get('word/document.xml')!).toString();
  const xml = body(before);
  expect(xml).not.toBe(before);
  parts.set('word/document.xml', Buffer.from(xml));
  return zipSync(Object.fromEntries(parts));
}

test('the same phrase in another paragraph and earlier in this paragraph stays put, including across tab and emoji offsets', async () => {
  const bytes = await fixture(
    (s) => s.replace('Count </w:t></w:r>', 'Count monthly visits 🧭</w:t><w:tab/></w:r>'),
    'table',
  );
  await expect(
    editOffice(bytes, { replacements: [{ find: marked, replace: replacement }] }),
  ).rejects.toThrow('More than one');
  const output = await editOffice(bytes, { reviewId: await rev(bytes), replacements: [change] });
  expect(output.changes).toBe(1);
  const after = await readOfficeArchive(output.bytes);
  const review = inspectWord(after);
  const lines = review.stories.get('word/document.xml')!.map((l) => l.text);
  expect(lines.slice(1, 3)).toEqual([
    'Count monthly visits only.',
    'Count monthly visits 🧭\tmonthly recorded visits only.',
  ]);
  expect(review.feedback.entries.find((e) => e.id === 'c-7')).toMatchObject({
    quote: replacement,
    word: { paragraph: 3 },
  });
  const before = await readOfficeArchive(bytes);
  expect(
    [...after.keys()].filter((k) => !Buffer.from(after.get(k)!).equals(before.get(k)!)),
  ).toEqual(['word/document.xml']);
});

test('independent marked phrases in one paragraph are applied in either order with complete readback', async () => {
  const bytes = await fixture(
    (s) => s.replace('</w:p><w:p w14:paraId="00100007">', '<w:r><w:t>…</w:t></w:r>'),
    'dense',
  );
  const reviewId = await rev(bytes);
  const edits = [
    { commentId: 'c-20', find: '原句', replace: '比较长的新句' },
    { commentId: 'c-21', find: 'A & B', replace: 'A < B' },
  ];
  for (const replacements of [edits, [...edits].reverse()]) {
    const after = await editOffice(bytes, { reviewId, replacements });
    expect(after.changes).toBe(2);
    const doc = inspectWord(await readOfficeArchive(after.bytes));
    expect(doc.stories.get('word/document.xml')!.at(-1)?.text).toBe(
      '目标比较长的新句目标原句…A < B',
    );
    expect(
      doc.feedback.entries.filter((e) => ['c-20', 'c-21'].includes(e.id)).map((e) => e.quote),
    ).toEqual(['目标比较长的新句', 'A < B']);
    await expect(editOffice(after.bytes, { reviewId, replacements })).rejects.toThrow('reviewId');
  }
});

test('unavailable anchors, overlapping teachers and a phrase repeated inside a quote never expand to global replacement', async () => {
  for (const [mode, edit] of [
    ['sameRange', change],
    ['collapsed', change],
    ['cross', { commentId: 'c-10', find: 'first', replace: '1' }],
    ['normal', { ...change, commentId: 'c-8' }],
    ['normal', { commentId: 'c-9', find: 'Prior', replace: 'Today' }],
  ] as const) {
    const source = await reviewedWord(mode);
    await expect(
      editOffice(source, { reviewId: await rev(source), replacements: [edit] }),
    ).rejects.toThrow('open Word comment');
  }
  const source = await fixture((s) => s.replace('monthly </w:t>', 'monthly monthly </w:t>'));
  await expect(
    editOffice(source, {
      reviewId: await rev(source),
      replacements: [{ ...change, find: 'monthly' }],
    }),
  ).rejects.toThrow('open Word comment');
});

test('a bad member rejects the entire batch, including duplicate, mixed, stale and empty quotes', async () => {
  const source = await reviewedWord(),
    reviewId = await rev(source);
  const invalid: TextReplacement[][] = [
    [change, change],
    [change, { find: 'Study', replace: 'Other' }],
    [{ ...change, part: 'word/document.xml' }],
    [{ ...change, paragraph: 1 }],
    [{ ...change, offset: 6 }],
    [{ ...change, all: true }],
    [{ ...change, replace: ' ' }],
    [{ ...change, replace: 'Bad\u0001text' }],
    [{ ...change, find: 'Count' }],
    [{ ...change, replace: marked }],
  ];
  for (const replacements of invalid)
    await expect(editOffice(source, { reviewId, replacements })).rejects.toThrow(
      'open Word comment',
    );
  for (const extra of [
    {},
    { reviewId: 'old' },
    { reviewId, cells: [] },
    { reviewId, replies: { reviewId, items: [] } },
  ])
    await expect(editOffice(source, { ...extra, replacements: [change] })).rejects.toThrow(
      'reviewId',
    );
  await expect(
    editOffice(source, { reviewId, replacements: [{ find: marked, replace: replacement }] }),
  ).rejects.toThrow('open Word comment');
  const response = await editOffice(source, {
    reviewId,
    replacements: [{ ...change, find: 'monthly', replace: 'daily' }],
  });
  expect(
    (await readFeedback(response.bytes, 'docx')).items.find((e) => e.id === 'c-7')?.quote,
  ).toBe('daily visits');
});
