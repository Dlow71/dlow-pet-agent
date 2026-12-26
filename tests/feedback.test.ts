import { test, expect } from 'bun:test';
import { mkdtemp, rm, writeFile, symlink, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCapabilities } from '../packages/capabilities/src';
import {
  readFeedback,
  editOffice,
  readOffice,
  readOfficeArchive,
  readPdf,
} from '../packages/capabilities/src/office';
import { inspectWord, patchMarkedText } from '../packages/capabilities/src/word-feedback';
import { feedbackPage, FeedbackIndex } from '../packages/capabilities/src/feedback';
import { readProjectDocument } from '../packages/agent-adapter/src/workspace';
import { feedbackThreads, type FeedbackEntry } from '../packages/contracts/src/feedback';
import { reviewRequest, reviewAnswer, fitsReviewScope } from '../packages/contracts/src/office';
import {
  matchFeedback,
  pendingMatches,
  feedbackSlice,
  feedbackFingerprint,
} from '../apps/desktop/src/office/feedback';
import { rotateBounds, markStacks, visualCrop } from '../apps/desktop/src/office/pdf-regions';
import { processFile } from '../apps/desktop/src/office/engine';
import { wordParagraph, select, plan, type Piece } from '../apps/desktop/src/office/document';
import {
  marked,
  replacement,
  noteText,
  replyText,
  reviewedPdf,
  reviewedWord,
} from '../packages/capabilities/test/review-documents';

const name = 'feedback.docx';
test('DOCX feedback preserves replies, resolved state, highlights, multiple runs and paragraphs, and prior revisions', async () => {
  const bytes = await reviewedWord('cross');
  const result = await readFeedback(bytes, 'docx');
  expect(result.total).toBe(7);
  expect(result).toMatchObject({
    threadCount: 6,
    replyCount: 1,
    resolvedCount: 1,
    revisionCount: 2,
  });
  const resolved = feedbackPage({ entries: result.items, format: 'docx' }, 0, false, '已解决');
  expect(resolved.items).toHaveLength(1);
  expect(resolved.items[0].resolved).toBe(true);
  expect(feedbackPage({ entries: result.items, format: 'docx' }, 0, false, 'reply')).toMatchObject({
    threadCount: 1,
    replyCount: 1,
    total: 2,
  });
  const threads = feedbackThreads(result.items);
  expect(threads).toHaveLength(6);
  expect(threads[0].entry).toMatchObject({
    body: noteText,
    author: 'Reviewer A',
    quote: marked,
    word: { paragraph: 2, offset: 6, endOffset: 20 },
  });
  expect(threads[0].replies[0]).toMatchObject({
    body: replyText,
    author: 'Student',
    parentId: threads[0].entry.id,
  });
  expect(threads[1].entry.resolved).toBe(true);
  expect(threads[2].entry).toMatchObject({ kind: 'deletion', quote: 'users' });
  expect(threads[3].entry).toMatchObject({ kind: 'insertion', quote: 'visits' });
  expect(threads[4].entry).toMatchObject({ kind: 'highlight', quote: 'Marked' });
  expect(threads[5].entry).toMatchObject({
    quote: 'first\nsecond',
    word: { paragraph: 6, endParagraph: 7 },
  });
  const body = await readOffice(bytes);
  expect(JSON.stringify(body.blocks)).toContain('Total visits');
  expect(JSON.stringify(body.blocks)).not.toContain('users');
  expect(JSON.stringify(body.blocks)).not.toContain(noteText);
  expect(body.feedback).toMatchObject({ total: 7, nextCursor: 4 });
  const view = await processFile({ name, bytes });
  expect(matchFeedback(view.pieces, threads[5].entry, false).selection).toBeUndefined();
  expect(matchFeedback(view.pieces, threads[2].entry, false).selection).toBeUndefined();
});

test('DOCX reads alternate namespace prefixes, custom comment parts, orphan and point notes without guessing quotes', async () => {
  const parts = await readOfficeArchive(await reviewedWord());
  const body = Buffer.from(parts.get('word/document.xml')!).toString();
  parts.set(
    'word/document.xml',
    Buffer.from(
      body
        .replace(/<w:commentRange(?:Start|End) w:id="7"\/>/g, '')
        .replace('xmlns:w=', 'xmlns:a1=')
        .replaceAll('w:', 'a1:'),
    ),
  );
  const xml = Buffer.from(parts.get('word/comments.xml')!)
    .toString()
    .replace(
      '</w:comments>',
      '<w:comment w:id="70"><w:p><w:r><w:t>Unplaced</w:t></w:r></w:p></w:comment></w:comments>',
    );
  parts.delete('word/comments.xml');
  parts.set('word/notes/reviews.xml', Buffer.from(xml));
  parts.set(
    'word/_rels/document.xml.rels',
    Buffer.from(
      Buffer.from(parts.get('word/_rels/document.xml.rels')!)
        .toString()
        .replace('Target="comments.xml"', 'Target="notes/reviews.xml"'),
    ),
  );
  const result = inspectWord(parts).feedback.entries;
  const point = result.find((e) => e.id === 'c-7')!;
  expect(point.nearby).toBe('Count monthly visits only.');
  expect(point.quote).toBeUndefined();
  expect(point.word?.offset).toBe(point.word?.endOffset);
  expect(result.find((e) => e.id === 'c-70')?.word).toBeUndefined();
  parts.set('word/notes/reviews.xml', Buffer.from('<!DOCTYPE comments>' + xml));
  expect(() => inspectWord(parts)).toThrow('External entities');
});

test('table cells and body stories with identical text stay in XML order and only the commented body range is updated', async () => {
  const bytes = await reviewedWord('table');
  const view = await processFile({ name, bytes });
  const comment = feedbackThreads(view.feedback!.entries).find((t) => t.entry.id === 'c-7')!.entry;
  expect(comment.word?.paragraph).toBe(3);
  const table = wordParagraph(view.pieces, 2)!;
  expect(table.text).toBe('Count monthly visits only.');
  expect(table.at).toMatchObject({ kind: 'docx', story: expect.stringContaining(':t0:') });
  const { piece, selection } = matchFeedback(view.pieces, comment, false);
  expect(piece).toBe(view.pieces[2]);
  expect(piece?.label).toBe('¶ 3');
  expect(selection?.text).toBe(marked);
  for (const tracked of [true, false]) {
    const updated = await processFile({
      name,
      bytes,
      edits: [{ selection: selection!, replacement }],
      tracked,
    });
    const parts = await readOfficeArchive(updated.bytes!);
    const lines = inspectWord(parts).stories.get('word/document.xml')!;
    expect(lines[1].text).toBe('Count monthly visits only.');
    expect(lines[2].text).toBe('Count monthly recorded visits only.');
    expect(updated.feedback?.entries.find((e) => e.id === 'c-7')?.word?.paragraph).toBe(3);
  }
  const gap = view.pieces.filter((p) => p.sourceParagraph !== 2);
  expect(wordParagraph(gap, 2)).toBeUndefined();
  expect(wordParagraph(gap, 3)).toBe(piece);
  expect(
    matchFeedback(
      view.pieces.filter((p) => p.sourceParagraph !== 3),
      comment,
      false,
    ),
  ).toEqual({});
});

test('exact marked rewrites reattach the source range and keep old reviewers for applied and tracked copies', async () => {
  for (const mode of ['normal', 'fullReply'] as const) {
    const bytes = await reviewedWord(mode);
    const view = await processFile({ name, bytes });
    const original = feedbackThreads(view.feedback!.entries)[0];
    const { piece, selection } = matchFeedback(view.pieces, original.entry, false);
    expect(selection?.editable).toBe(true);
    expect(selection?.text).toBe(marked);
    expect(select(piece!).editable).toBe(false);
    expect(() =>
      plan(view.pieces, [{ selection: { ...select(piece!), editable: true }, replacement }]),
    ).toThrow();
    for (const tracked of [false, true]) {
      const output = await processFile({
        name,
        bytes,
        edits: [{ selection: selection!, replacement }],
        tracked,
      });
      expect(output.pieces[1].text).toContain(replacement);
      const source = await readOfficeArchive(bytes),
        next = await readOfficeArchive(output.bytes!);
      for (const key of ['word/comments.xml', 'word/commentsExtended.xml'])
        expect(next.get(key)).toEqual(source.get(key));
      const feedback = await readFeedback(output.bytes!, 'docx');
      const thread = feedbackThreads(feedback.items).find((v) => v.entry.id === original.entry.id)!;
      expect(thread.entry.quote).toEqual(replacement);
      expect(thread.replies[0].body).toEqual(replyText);
      expect(await feedbackFingerprint(original, 'original')).toBe(
        await feedbackFingerprint(thread, 'updated'),
      );
      expect(feedback.items.filter((e) => e.author === 'Waven')).toHaveLength(tracked ? 2 : 0);
      expect(feedback.items.filter((e) => e.author === 'Reviewer B')).toHaveLength(2);
    }
    expect((await readFeedback(bytes, 'docx')).items[0].quote).toBe(marked);
  }
}, 30000);

test('read-only Word review exposes accepted text with no editable targets', async () => {
  const bytes = await reviewedWord('protected');
  const view = await processFile({ name, bytes, reviewOnly: true });
  expect(view.pieces.every((p) => p.readOnly)).toBe(true);
  expect(view.pieces[3].text).toEqual('Total visits');
  expect(view.feedback?.entries[0].quote).toEqual(marked);
  expect(matchFeedback(view.pieces, view.feedback!.entries[0], false).selection).toBeUndefined();
  await expect(
    editOffice(bytes, { replacements: [{ find: marked, replace: replacement }] }),
  ).rejects.toThrow('read-only');
  await expect(processFile({ name, bytes, reviewOnly: true, edits: [] })).rejects.toThrow(
    'read-only',
  );
});

test('two reviewers on the same range and standalone highlights follow both tracked and accepted copies', async () => {
  const bytes = await reviewedWord('sameRange');
  const view = await processFile({ name, bytes });
  const first = view.feedback!.entries.find((e) => e.id === 'c-7')!;
  const second = view.feedback!.entries.find((e) => e.id === 'c-8')!;
  const highlight = view.feedback!.entries.find((e) => e.kind === 'highlight')!;
  const selection = matchFeedback(view.pieces, first, false).selection!;
  expect(selection.text).toBe(marked);
  expect(matchFeedback(view.pieces, second, false).selection).toEqual(selection);
  expect(matchFeedback(view.pieces, { ...first, resolved: true }, false).selection).toBeUndefined();
  for (const tracked of [true, false]) {
    const updated = await processFile({
      name,
      bytes,
      tracked,
      edits: [
        { selection, replacement },
        {
          selection: matchFeedback(view.pieces, highlight, false).selection!,
          replacement: 'Revised text',
        },
      ],
    });
    const checked = (await readFeedback(updated.bytes!, 'docx')).items;
    for (const item of [first, second])
      expect(checked.find((e) => e.id === item.id)).toMatchObject({
        quote: replacement,
        body: item.body,
      });
    expect(checked.find((e) => e.kind === 'highlight')?.quote).toBe('Revised text');
  }
}, 15000);

test('overlapping PDF notes share a marker and long review batches are bounded by serialized size', () => {
  const a: FeedbackEntry = {
    kind: 'comment',
    id: '1',
    pdf: { page: 1, bounds: [0.1, 0.1, 0.05, 0.05] },
  };
  const b = { ...a, id: '2' };
  expect(markStacks([a, b, { ...b, id: '3', parentId: '2' }], 1)).toEqual([[a, b]]);
  expect(markStacks([a, b], 2)).toEqual([]);
  const reference = { label: 'Comment', text: '注'.repeat(3800), editable: false };
  expect(fitsReviewScope(Array(5).fill(reference))).toBe(true);
  expect(fitsReviewScope(Array(6).fill(reference))).toBe(false);
});

test('undated feedback keeps local progress across a revision but new notes and replies require review', async () => {
  const first = feedbackThreads((await readFeedback(await reviewedWord(), 'docx')).items)[0];
  const old = { ...first, entry: { ...first.entry, date: undefined } };
  const key = await feedbackFingerprint(old, 'base');
  const changed = (patch: Partial<FeedbackEntry>) =>
    feedbackFingerprint({ ...old, entry: { ...old.entry, ...patch } }, 'base2');
  expect(await changed({ quote: replacement })).toBe(key);
  expect(await changed({ body: 'Please check the source again' })).not.toBe(key);
  expect(await changed({ word: { ...old.entry.word!, paragraph: 42 } })).not.toBe(key);
  expect(await feedbackFingerprint({ ...old, replies: [] }, 'base')).not.toBe(key);
});

test('dense annotations open in a light preview and the full index retains every note and paragraph', async () => {
  const bytes = await reviewedWord('dense');
  let opens = 0;
  const layout = () => opens++;
  const initial = await processFile({ name, bytes, preferQuickReview: true }, layout);
  expect(initial.quickReview).toBe(true);
  expect(initial.pieces.every((p) => p.readOnly)).toBe(true);
  const full = await processFile({ name, bytes }, layout);
  expect(full.quickReview).toBeUndefined();
  expect(initial.feedback).toEqual(full.feedback);
  expect(full.pieces.map((p) => p.text.replaceAll('\ufffc', ''))).toEqual(
    initial.pieces.map((p) => p.text),
  );
  const normal = { name, bytes: await reviewedWord(), preferQuickReview: true };
  await processFile({ ...normal, reviewOnly: true }, layout);
  await processFile({ ...normal, feedbackOnly: true }, layout);
  expect(opens).toBe(0);
  expect((await processFile(normal, layout)).quickReview).toBeUndefined();
  expect(opens).toBe(1);
});

test('the fast save changes just the chosen text nodes and reopens the exact reviewed ranges', async () => {
  const bytes = await reviewedWord('dense');
  const source = await readOfficeArchive(bytes);
  const view = await processFile({ name, bytes });
  const tasks = [
    ['c-20', '新的内容 🐟 <a> & 文本'],
    ['c-21', ' A & C '],
  ].map(([id, replacement]) => {
    const e = view.feedback!.entries.find((x) => x.id === id)!;
    const choice = matchFeedback(view.pieces, e, false).selection;
    expect(choice?.editable).toBe(true);
    return { selection: choice!, replacement };
  });
  const result = await processFile({ name, bytes, edits: tasks });
  const after = await readOfficeArchive(result.bytes!);
  const main = 'word/document.xml';
  expect([...after.keys()].sort()).toEqual([...source.keys()].sort());
  for (const [path, data] of source) if (path !== main) expect(after.get(path)).toEqual(data);
  const expected = Buffer.from(source.get(main)!)
    .toString()
    .replace('目标原句', '新的内容 🐟 &lt;a&gt; &amp; 文本')
    .replace('A &amp; B', ' A &amp; C ');
  expect(Buffer.from(after.get(main)!).toString()).toEqual(expected);
  expect(result.feedback!.entries.find((e) => e.id === 'c-20')?.quote).toBe(tasks[0].replacement);
  expect(result.feedback!.entries.find((e) => e.id === 'c-21')?.quote).toBe(tasks[1].replacement);
  const tracked = await processFile({ name, bytes, edits: tasks.slice(0, 1), tracked: true });
  expect(tracked.feedback?.entries.filter((e) => e.author === 'Waven')).toHaveLength(2);
  expect(tracked.feedback?.entries.find((e) => e.id === 'c-20')?.quote).toBe(tasks[0].replacement);
});
test('a partial or ambiguous text node never takes the quick save path', async () => {
  const raw = (await readOfficeArchive(await reviewedWord())).get('word/document.xml')!;
  const patch = (id: string, text: string, source = raw) =>
    patchMarkedText(source, new Map([[id, text]]));
  expect(patch('c-7', 'one run')).toBeUndefined();
  expect(patch('c-1', 'unknown')).toBeUndefined();
  expect(patch('c-9', 'bad\ntext')).toBeUndefined();
  expect(patch('c-9', 'bad\uD800text')).toBeUndefined();
  const xml = Buffer.from(raw).toString().replaceAll('<w:p ', '\r\n  <w:p ');
  const text = patch('c-9', '新值', Buffer.from(xml));
  expect(Buffer.from(text!).toString()).toBe(xml.replace('Prior note', '新值'));
  expect(
    patch('c-9', 'new', Buffer.from(xml.replace('Prior note', '<![CDATA[Prior note]]>'))),
  ).toBeUndefined();
  expect(
    patch('c-9', 'new ', Buffer.from(xml.replaceAll(' xml:space="preserve"', ''))),
  ).toBeUndefined();
});

test('free typing repair requires an unchanged outside context and a surviving reference', async () => {
  const previous = await reviewedWord();
  const bytes = await reviewedWord('collapsed');
  const reopened = await processFile({ name, bytes, previous });
  expect(reopened.bytes).toBeDefined();
  expect((await readFeedback(reopened.bytes!, 'docx')).items[0].quote).toBe(replacement);
  await expect(
    processFile({ name, previous, bytes: await reviewedWord('removed') }),
  ).rejects.toThrow('preserve review marks');
});

test('Pi literal Word editing preserves marks and refuses a crossing replacement or revision damage', async () => {
  const bytes = await reviewedWord();
  const out = await editOffice(bytes, { replacements: [{ find: marked, replace: replacement }] });
  expect((await readFeedback(out.bytes, 'docx')).items[0].quote).toBe(replacement);
  for (const find of ['Count monthly', 'visits only.', 'Total visits']) {
    await expect(editOffice(bytes, { replacements: [{ find, replace: 'drop' }] })).rejects.toThrow(
      'review range',
    );
  }
  await expect(
    editOffice(bytes, { replacements: [{ find: marked, replace: '' }] }),
  ).rejects.toThrow('preserve');
});

test('PDF extraction keeps page text separate from note bodies, normalizes coordinates, and excludes hidden or non-review data', async () => {
  const bytes = reviewedPdf();
  const result = await readFeedback(bytes, 'pdf');
  expect(result.total).toBe(5);
  expect(result.hidden).toBe(1);
  expect(result.imagePages).toEqual([2]);
  expect(result.partial).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain('Hidden note');
  expect(JSON.stringify(result)).not.toContain('Link text');
  const threads = feedbackThreads(result.items);
  expect(threads).toHaveLength(4);
  expect(threads[0].entry).toMatchObject({
    author: 'Reviewer A',
    body: noteText,
    quote: marked,
    pdf: { page: 1 },
  });
  expect(threads[0].replies[0].body).toEqual(replyText);
  expect(threads[1].entry).toMatchObject({ kind: 'freeText', body: 'Revise methods.' });
  expect(threads[2].entry).toMatchObject({ kind: 'ink', visual: true, pdf: { page: 2 } });
  expect(threads[2].entry.quote).toBeUndefined();
  expect(threads[3].entry).toMatchObject({ kind: 'stamp', body: 'Check draft' });
  const box = threads[2].entry.pdf!.bounds!;
  expect(box[0]).toBeCloseTo(600 / 750, 4);
  expect(box[1]).toBeCloseTo(50 / 550, 4);
  for (const turns of [1, 2, 3]) {
    const again = rotateBounds(rotateBounds(box, turns), 4 - turns);
    again.forEach((v, i) => expect(v).toBeCloseTo(box[i], 6));
  }
  const read = await readPdf(bytes);
  expect(read.blocks).toHaveLength(1);
  expect(read.blocks[0].text.trim()).toBe(marked);
  expect(read.feedback.total).toBe(5);
  const view = await processFile({ name: 'annotated.PDF', bytes });
  expect(view.feedback?.entries).toEqual(result.items);
  expect(view.pieces[0].readOnly).toBe(true);
  expect(bytes).toEqual(reviewedPdf());
  await expect(readPdf(new Uint8Array([1, 2, 3]))).rejects.toThrow('Invalid PDF');
  await expect(readFeedback(bytes, 'pdf', 0, false, AbortSignal.abort())).rejects.toThrow();
});

test('PDF review states remain attributed to the reply and private reply chains are excluded', async () => {
  const result = await readFeedback(reviewedPdf(true), 'pdf');
  expect(result.hidden).toBe(4);
  expect(JSON.stringify(result)).not.toContain('Private');
  expect(JSON.stringify(result)).not.toContain('NoView');
  const [first] = feedbackThreads(result.items);
  expect(first.entry.resolved).toBeUndefined();
  expect(first.entry.state).toBeUndefined();
  expect(first.replies[1]).toMatchObject({ author: 'Teacher', state: 'Accepted', parentId: '7R' });
});

test('batch review stages pending, safe, unrelated paragraphs and leaves collisions for the next pass', () => {
  const make = (id: string, key: string, kind: FeedbackEntry['kind'] = 'comment') => ({
    entry: { id, kind },
    replies: [],
    selection: { key, offset: 0, label: key, text: 'text', editable: true },
  });
  const all = [
    make('1', 'p1'),
    make('2', 'p1'),
    make('3', 'p2'),
    { ...make('4', 'p3'), entry: { ...make('4', 'p3').entry, resolved: true } },
    make('5', 'p4', 'insertion'),
    { entry: { id: '6', kind: 'comment' as const }, replies: [] },
    make('7', 'p5'),
  ];
  const choose = (done: string[]) =>
    pendingMatches(all, (e) => done.includes(e.id)).map(({ entry }) => entry.id);
  expect(choose([])).toEqual(['1', '3', '7']);
  expect(choose(['1', '7'])).toEqual(['2', '3']);
  expect(choose(['1', '2', '3', '7'])).toEqual([]);
});
test('region preview stays inside a page, supports rotations and needs manual input on large marks', async () => {
  const pdf = await readFeedback(reviewedPdf(), 'pdf');
  const ink = pdf.items.find((e) => e.kind === 'ink')!;
  const box = visualCrop(ink)!;
  const anchor = ink.pdf!.bounds!;
  expect(box[0]).toBeLessThan(anchor[0]);
  expect(box[2]).toBeGreaterThan(anchor[2]);
  expect(rotateBounds(box, 1)[2]).toBe(box[3]);
  expect(visualCrop(pdf.items[0])).toBeUndefined();
  expect(visualCrop({ ...ink, pdf: { page: 2, bounds: [0, 0, 1, 1] } })).toBeUndefined();
  const edge = visualCrop({ ...ink, pdf: { page: 2, bounds: [0, 0.98, 0.16, 0.02] } })!;
  expect(edge[0]).toBe(0);
  expect(edge[1] + edge[3]).toBeCloseTo(1);
});

test('only a unique contiguous Word passage can accompany a PDF annotation as an editable target', async () => {
  const result = await readFeedback(reviewedPdf(), 'pdf');
  const thread = feedbackThreads(result.items)[0];
  const piece: Piece = {
    key: 'one',
    label: '¶ 1',
    at: { kind: 'docx', story: 'body', paragraph: 'p' },
    text: 'Count monthly visits only.',
  };
  const found = matchFeedback([piece], thread.entry, true);
  expect(found.selection).toMatchObject({ editable: true, text: marked, offset: 6 });
  for (const text of [marked + ' ' + marked, 'unrelated', 'monthly\nvisits'])
    expect(matchFeedback([{ ...piece, text }], thread.entry, true).selection).toBeUndefined();
  expect(
    matchFeedback([piece, { ...piece, key: 'two' }], thread.entry, true).selection,
  ).toBeUndefined();
  expect(
    matchFeedback([{ ...piece, readOnly: true }], thread.entry, true).selection,
  ).toBeUndefined();
  expect(
    matchFeedback(
      [{ ...piece, text: '所有学生都参加' }],
      { ...thread.entry, quote: '所有学⽣' },
      true,
    ).selection?.text,
  ).toBe('所有学生');
  const ref = feedbackSlice(thread, '批注.pdf', 'local-hash', (s) => s);
  const request = reviewRequest({
    format: 'docx',
    instruction: 'Review',
    language: 'en',
    passages: [found.selection!, ref],
  });
  expect(request.passages[1].editable).toBe(false);
  expect(request.passages[1].text).toContain(replyText);
  expect(JSON.stringify(request)).not.toContain('local-hash');
  expect(() =>
    reviewAnswer(
      request,
      JSON.stringify({
        summary: 'x',
        sources: [],
        changes: [{ id: 2, before: ref.text, after: 'replace', reason: 'x', sources: [] }],
      }),
    ),
  ).toThrow();
  expect(() => reviewRequest({ ...request, format: 'pdf' })).toThrow();
  expect(() => reviewRequest({ ...request, passages: [{ ...ref, image: 'bad' }] })).toThrow();
  expect(() =>
    reviewRequest({ ...request, passages: [{ ...ref, editable: true, image: '/9j/AA==' }] }),
  ).toThrow();
});

test('bounded receipts support independent cursors, clipped text, duplicate IDs and cyclic replies', () => {
  const index = new FeedbackIndex({ format: 'docx', entries: [] });
  for (let i = 0; i < 64; i++)
    index.add({ id: String(i), kind: 'comment', body: 'x'.repeat(i === 9 ? 5000 : 310) });
  index.add({ id: '0', kind: 'comment' });
  expect(index.data.partial).toBe(true);
  expect(index.data.entries[9].clipped).toBe(true);
  const ids: string[] = [];
  for (let cursor: number | null = 0; cursor !== null;) {
    const page = feedbackPage(index.data, cursor);
    ids.push(...page.items.map((x) => x.id));
    cursor = page.nextCursor;
  }
  expect(new Set(ids).size).toBe(64);
  expect(() => feedbackPage(index.data, -1)).toThrow();
  const cyclic: FeedbackEntry[] = [
    { id: 'a', kind: 'comment', parentId: 'b' },
    { id: 'b', kind: 'comment', parentId: 'a' },
  ];
  expect(feedbackThreads(cyclic)).toHaveLength(2);
});

test('a per-task review cache detects same-name edits and never bypasses authorization or cancellation', async () => {
  const seen: string[] = [];
  let bytes = reviewedPdf();
  const cap = createCapabilities({
    enabled: { office: true, browser: false, computer: false, local: false },
    operationId: (id) => id,
    callHost: async (name) => {
      seen.push(name);
    },
    readProjectDocument: async (path) => {
      seen.push(path);
      return bytes;
    },
  });
  try {
    const tool = cap.tools.find((t) => t.name === 'read_feedback')!;
    const query = { path: 'mentor.pdf' };
    const read = async () => JSON.parse((await tool.execute('1', query)).content[0].text);
    const first = await read();
    expect(first.items[2].body).toBe('Revise methods.');
    expect(await read()).toEqual(first);
    bytes = Buffer.from(
      Buffer.from(bytes).toString('latin1').replace('Revise methods.', 'Review methods.'),
      'latin1',
    );
    expect((await read()).items[2].body).toEqual('Review methods.');
    expect(seen).toEqual(Array(3).fill(['check_capability', 'mentor.pdf']).flat());
    await expect(tool.execute('1', query, AbortSignal.abort())).rejects.toThrow();
  } finally {
    await cap.dispose();
  }
});

test('Pi Office tool uses the capability gate and limits project reads to selected, non-hidden, non-link documents', async () => {
  const base = await mkdtemp(join(tmpdir(), 'feedback-path-'));
  const root = join(base, 'project');
  const checked: string[] = [];
  const cap = createCapabilities({
    enabled: { office: true, browser: false, computer: false, local: false },
    operationId: (id) => id,
    callHost: async (name) => {
      checked.push(name);
      if (name === 'read_asset')
        return {
          asset: { extension: 'pdf' },
          dataBase64: Buffer.from(reviewedPdf()).toString('base64'),
        };
    },
    readProjectDocument: (path, signal) => readProjectDocument(root, path, signal),
  });
  try {
    await mkdir(root);
    await writeFile(join(root, 'inside.docx'), await reviewedWord());
    await writeFile(join(base, 'outside.pdf'), reviewedPdf());
    await symlink(join(base, 'outside.pdf'), join(root, 'outside.pdf'));
    const tool = cap.tools.find((t) => t.name === 'read_feedback')!;
    const pdf = await tool.execute('1', { assetId: 'asset' });
    expect(checked).toEqual(['check_capability', 'read_asset']);
    expect(JSON.stringify(pdf.content)).toContain(noteText);
    const word = await tool.execute('2', { path: 'inside.docx' });
    expect(JSON.stringify(word.content)).toContain(replyText);
    for (const path of [
      '../outside.pdf',
      'outside.pdf',
      '.hidden.pdf',
      join(root, 'inside.docx'),
      'file.txt',
    ])
      await expect(tool.execute('3', { path })).rejects.toThrow();
    await expect(tool.execute('4', { path: 'inside.docx', assetId: 'asset' })).rejects.toThrow();
  } finally {
    await cap.dispose();
    await rm(base, { recursive: true, force: true });
  }
});
