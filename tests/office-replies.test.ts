import { test, expect } from 'bun:test';
import { processFile } from '../apps/desktop/src/office/engine';
import {
  matchFeedback,
  feedbackFingerprint,
  progressAfterReplies,
} from '../apps/desktop/src/office/feedback';
import { remarkAnchors, targets } from '../apps/desktop/src/office/comparison';
import { feedbackThreads } from '../packages/contracts/src/feedback';
import { readFeedback } from '../packages/capabilities/src/office';
import {
  marked,
  replacement,
  noteText,
  reviewedWord,
  replyText as original,
} from '../packages/capabilities/test/review-documents';

const name = 'response.docx';
const author = '示范作者';
const items = [
  { commentId: 'c-7', text: '修改见表 2。\n口径为人次。' },
  { commentId: 'c-10', text: '分别列出两段结果。' },
];

test('a reply-only version shows exactly the new messages, with no body edit or individual undo target', async () => {
  const bytes = await reviewedWord('cross');
  const before = await processFile({ name, bytes });
  const written = await processFile({ name, bytes, replies: { author, items } });
  expect(written.bytes).toBeDefined();
  expect(written.feedback!.entries.length).toBe(before.feedback!.entries.length + 2);
  const { comparison } = await processFile({ name, bytes: written.bytes!, compareWith: bytes });
  expect(comparison?.total).toBe(2);
  const changes = comparison!.changes;
  expect(changes.map((c) => c.after)).toEqual(items.map((i) => i.text));
  const destinations = remarkAnchors(changes, written.pieces, written.feedback);
  expect([...destinations]).toEqual([
    [0, 'c-7'],
    [1, 'c-10'],
  ]);
  expect(remarkAnchors(changes, [], written.feedback).size).toBe(0);
  expect(remarkAnchors(changes, written.pieces, { ...written.feedback!, partial: true }).size).toBe(
    0,
  );
  const entry = written.feedback!.entries.find((e) => e.body === items[0].text)!;
  const repeated = {
    ...written.feedback!,
    entries: [...written.feedback!.entries, { ...entry, id: 'c-777' }],
  };
  expect([...remarkAnchors(changes, written.pieces, repeated)]).toEqual([[1, 'c-10']]);
  expect(
    remarkAnchors(
      [
        { ...changes[0], label: '¶ 1' },
        { ...changes[0], kind: 'removed' },
        { ...changes[0], after: 'different' },
        { ...changes[0], remark: { ...changes[0].remark!, author: 'another' } },
      ],
      written.pieces,
      written.feedback,
    ).size,
  ).toBe(0);
  expect(changes[0]).toMatchObject({
    kind: 'added',
    label: '¶ 2',
    remark: { type: 'Reply', author, context: noteText },
  });
  expect(changes[1]).toMatchObject({
    kind: 'added',
    label: '¶ 6–7',
    remark: { type: 'Reply', author, context: 'Compare both paragraphs' },
  });
  expect(targets(changes, written.pieces)).toEqual([undefined, undefined]);
  const reverse = await processFile({ name, bytes, compareWith: written.bytes! });
  expect(reverse.comparison!.changes.map((c) => [c.kind, c.before])).toEqual(
    items.map((i) => ['removed', i.text]),
  );
  const base = 'initial';
  const progress = await progressAfterReplies(
    before.feedback!,
    written.feedback!,
    items.map((i) => i.commentId),
    base,
  );
  const thread = feedbackThreads(before.feedback!.entries)[0];
  expect(progress[0].from).toBe(await feedbackFingerprint(thread, base));
  expect(progress[0].to).toBe(
    await feedbackFingerprint(feedbackThreads(written.feedback!.entries)[0], base),
  );
  expect(progress[0].from).not.toBe(progress[0].to);
  expect(JSON.stringify(progress)).not.toContain(author);
  expect((await readFeedback(bytes, 'docx')).replyCount).toBe(1);
}, 30000);

test('review and tracked replacement still target the selected quotation after writing a reply', async () => {
  for (const mode of ['normal', 'fullReply'] as const) {
    const bytes = await reviewedWord(mode);
    const written = await processFile({ name, bytes, replies: { author, items: [items[0]] } });
    const [thread] = feedbackThreads(written.feedback!.entries);
    expect(thread.entry.quote).toBe(marked);
    const { selection } = matchFeedback(written.pieces, thread.entry, false);
    expect(selection?.editable).toBe(true);
    for (const tracked of [false, true]) {
      const edited = await processFile({
        name,
        bytes: written.bytes!,
        edits: [{ selection: selection!, replacement }],
        tracked,
      });
      const notes = await readFeedback(edited.bytes!, 'docx');
      const [again] = feedbackThreads(notes.items);
      expect(again.entry.quote).toBe(replacement);
      expect(again.replies.map((r) => r.body)).toEqual([original, items[0].text]);
      expect(notes.revisionCount).toBe(tracked ? 4 : 2);
      const diff = await processFile({ name, bytes: edited.bytes!, compareWith: written.bytes! });
      expect(diff.comparison?.changes.map((c) => [c.kind, c.remark?.type])).toEqual([
        ['edited', undefined],
      ]);
    }
  }
}, 30000);

test('reply save is exclusive and reloads the writable document even in quick review', async () => {
  const bytes = await reviewedWord();
  const task = { name, bytes, replies: { author, items: [items[0]] } };
  for (const extra of [
    { name: 'notes.pdf' },
    { reviewOnly: true },
    { compareWith: bytes },
    { tracked: true },
    { edits: [] },
  ])
    await expect(processFile({ ...task, ...extra })).rejects.toThrow();
  const quick = await processFile({ ...task, preferQuickReview: true });
  const notes = await readFeedback(quick.bytes!, 'docx');
  expect(notes.replyCount).toBe(2);
  expect(notes.items.some((e) => e.body === items[0].text && e.author === author)).toBe(true);
  await expect(processFile({ ...task, bytes: quick.bytes! })).rejects.toThrow('already');
}, 30000);
