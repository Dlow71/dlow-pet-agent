import { expect, test } from 'bun:test';
import { reviewedWord, marked, noteText, replyText as previous } from '../test/review-documents';
import {
  readOfficeArchive,
  readFeedback,
  readOffice,
  editOffice,
  type ReviewCache,
} from './office';
import { inspectWord } from './word-feedback';
import { replyToWord } from './word-replies';
import { replyTarget, replyText } from '../../contracts/src/word-replies';
import { feedbackThreads } from '../../contracts/src/feedback';

const author = '陈 & 王';
const text = '表 1 改为“到访人次”。\nA & B < 5 📝';
const one = [{ commentId: 'c-7', text }];
const comments = 'word/comments.xml',
  ext = 'word/commentsExtended.xml',
  body = 'word/document.xml';
const rels = 'word/_rels/document.xml.rels',
  types = '[Content_Types].xml';
type Archive = Map<string, Uint8Array>;
const source = (parts: Archive, key: string) => Buffer.from(parts.get(key)!).toString();
const change = (parts: Archive, key: string, find: string | RegExp, value: string) => {
  const before = source(parts, key),
    next = before.replace(find, value);
  expect(next).not.toBe(before);
  parts.set(key, Buffer.from(next));
};

test('a batch appends real reference runs and threaded replies without rewriting the marked text', async () => {
  const parts = await readOfficeArchive(await reviewedWord('cross'));
  change(parts, body, /<w:body>/, '<w:body>\r\n');
  change(parts, body, /Study draft/, '草稿🌿');
  const saved = new Map([...parts].map(([k, v]) => [k, Buffer.from(v)]));
  const out = replyToWord(
    parts,
    [
      { commentId: 'c-10', text: '  两段均已复核。  ' },
      { commentId: 'c-7', text: text.replace('\n', '\r\n') },
    ],
    '  ' + author + ' ',
  );
  for (const [k, v] of parts) {
    expect(v).toEqual(saved.get(k)!);
    if (![body, comments, ext].includes(k)) expect(out.get(k)).toBe(v);
  }
  const original = source(parts, body),
    next = source(out, body);
  const newRun =
    /<w:r xmlns:w="[^"]+"><w:rPr><w:rStyle w:val="CommentReference"\/><\/w:rPr><w:commentReference w:id="(?:11|12)"\/><\/w:r>/g;
  expect(next.match(newRun)).toHaveLength(2);
  expect(next.replace(newRun, '')).toBe(original);
  expect(next.indexOf('commentReference w:id="12"')).toBeGreaterThan(
    next.indexOf('commentReference w:id="8"'),
  );
  const { stories, feedback, markers } = inspectWord(out);
  expect(stories.get(body)!.map((l) => l.text)).toEqual(
    inspectWord(parts)
      .stories.get(body)!
      .map((l) => l.text),
  );
  expect(markers.get('12')?.point).toEqual(markers.get('7')?.point);
  expect(markers.get('11')?.point).toEqual(markers.get('10')?.point);
  expect(feedback.partial).toBeFalsy();
  const threads = feedbackThreads(feedback.entries);
  expect(threads).toHaveLength(6);
  expect(threads[0].entry).toMatchObject({ quote: marked, body: noteText });
  expect(threads[0].replies.map((e) => e.body)).toEqual([previous, text]);
  expect(threads[0].replies[1]).toMatchObject({ author, parentId: 'c-7' });
  expect(threads[5].replies[0]).toMatchObject({ author, body: '两段均已复核。' });
  expect(threads[5].entry.quote).toBe('first\nsecond');
  expect(source(out, ext)).toContain('w15:paraIdParent="10000010"');
  expect(source(out, comments)).toContain('A &amp; B &lt; 5');
  expect(() => replyToWord(out, one, author)).toThrow('already');
  const again = replyToWord(out, [{ commentId: 'c-7', text: '请看附录。' }], author);
  expect(
    feedbackThreads(inspectWord(again).feedback.entries)[0].replies.map((e) => e.body),
  ).toEqual([previous, text, '请看附录。']);
});

test('legacy notes gain a single linked thread metadata part and a last-paragraph id', async () => {
  const parts = await readOfficeArchive(await reviewedWord());
  parts.delete(ext);
  change(parts, rels, /<Relationship Id="rId82"[^>]+\/>/, '');
  change(parts, types, /<Override [^>]+commentsExtended[^>]+\/>/, '');
  change(parts, comments, /\s+w14:paraId="[^"]+"/g, '');
  change(parts, comments, /<\/w:comment>/, '<w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:comment>');
  const first = replyToWord(parts, one, author);
  const next = replyToWord(first, [{ commentId: 'c-7', text: '第二条' }], author);
  expect(source(next, rels).match(/Target="commentsExtended.xml"/g)).toHaveLength(1);
  expect(source(next, types).match(/wordprocessingml.commentsExtended\+xml/g)).toHaveLength(1);
  const parent = source(next, comments).match(
    /w14:paraId="([0-7][A-F0-9]{7})"><w:r><w:t>第二段/,
  )?.[1];
  expect(parent).toBeTruthy();
  expect(source(next, ext).split('w15:paraIdParent="' + parent + '"')).toHaveLength(3);
  expect(feedbackThreads(inspectWord(next).feedback.entries)[0].replies.map((e) => e.body)).toEqual(
    [text, '第二条'],
  );
});

test('Word durable ids and dates are added consistently without dropping unrelated metadata', async () => {
  const parts = await readOfficeArchive(await reviewedWord());
  const ids = 'word/commentsIds.xml',
    meta = 'word/commentsExtensible.xml';
  for (const [name, version, n] of [
    ['commentsIds', '2016/09', 83],
    ['commentsExtensible', '2018/08', 84],
  ] as const) {
    change(
      parts,
      rels,
      '</Relationships>',
      `<Relationship Id="rId${n}" Type="http://schemas.microsoft.com/office/${version}/relationships/${name}" Target="${name}.xml"/></Relationships>`,
    );
    change(
      parts,
      types,
      '</Types>',
      `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${name}+xml"/></Types>`,
    );
  }
  parts.set(
    ids,
    Buffer.from(
      '<w16cid:commentsIds xmlns:w16cid="http://schemas.microsoft.com/office/word/2016/wordml/cid">' +
        [7, 8, 9]
          .map(
            (n) => `<w16cid:commentId w16cid:paraId="1000000${n}" w16cid:durableId="2000000${n}"/>`,
          )
          .join('') +
        '</w16cid:commentsIds>',
    ),
  );
  parts.set(
    meta,
    Buffer.from(
      '<w16cex:commentsExtensible xmlns:w16cex="http://schemas.microsoft.com/office/word/2018/wordml/cex"><w16cex:commentExtensible w16cex:durableId="20000007"/></w16cex:commentsExtensible>',
    ),
  );
  const out = replyToWord(parts, one, author);
  const id = source(out, ids).match(
    /w16cid:paraId="([A-F0-9]{8})" w16cid:durableId="([A-F0-9]{8})"\/><\/w16cid:commentsIds>/,
  );
  expect(id).toBeTruthy();
  const [, para, durable] = id!;
  expect(source(parts, ids)).not.toContain(durable);
  expect(source(out, ext)).toContain('w15:paraId="' + para + '" w15:paraIdParent="10000007"');
  expect(source(out, meta)).toContain('w16cex:durableId="20000007"');
  const date = inspectWord(out).feedback.entries.find((e) => e.id === 'c-10')?.date;
  expect(source(out, meta)).toContain(
    'w16cex:durableId="' + durable + '" w16cex:dateUtc="' + date + '"',
  );
  const missing = new Map(parts);
  missing.delete(ids);
  expect(() => replyToWord(missing, one, author)).toThrow();
});

test('a point comment can receive a reply without guessing a quote, with alternative prefixes', async () => {
  const parts = await readOfficeArchive(await reviewedWord('collapsed'));
  for (const key of [comments, body]) {
    change(parts, key, /xmlns:w=/, 'xmlns:wr=');
    change(parts, key, /\bw:/g, 'wr:');
  }
  const out = replyToWord(parts, one, author);
  const [thread] = feedbackThreads(inspectWord(out).feedback.entries);
  expect(thread.entry.nearby).toContain('monthly');
  expect(thread.entry.quote).toBeUndefined();
  expect(thread.replies.at(-1)?.body).toBe(text);
});

test('refuse invalid, duplicate, stale, partial or restricted reply requests atomically', async () => {
  const bytes = await reviewedWord();
  const parts = await readOfficeArchive(bytes);
  const original = source(parts, comments);
  expect(
    inspectWord(parts)
      .feedback.entries.filter(replyTarget)
      .map((e) => e.id),
  ).toEqual(['c-7']);
  for (const items of [
    [],
    [...one, ...one],
    ...[8, 9, 10, 11].map((n) => [...one, { commentId: 'c-' + n, text }]),
    Array.from({ length: 21 }, (_, i) => ({ commentId: 'c-' + i, text })),
  ])
    expect(() => replyToWord(parts, items, author)).toThrow();
  for (const body of [undefined, '', '  ', '\ufffc', 'A\tB', '\uD801', 'x'.repeat(1601)]) {
    expect(replyText(body)).toBe('');
    expect(() =>
      replyToWord(parts, [{ commentId: 'c-7', text: body as string }], author),
    ).toThrow();
  }
  for (const name of ['', '一\n二', 'x'.repeat(41)])
    expect(() => replyToWord(parts, one, name)).toThrow();
  for (const mode of ['protected', 'removed'] as const) {
    const file = await reviewedWord(mode);
    const limited = await readOfficeArchive(file);
    expect(() => replyToWord(limited, one, author)).toThrow();
    const cache: ReviewCache = {};
    await readOffice(file, 0, cache);
    expect(await readFeedback(file, 'docx', 0, false, undefined, cache)).not.toHaveProperty(
      'reviewId',
    );
  }
  for (const k of ['_xmlsignatures/sig1.xml', 'word/activeX/control.xml', 'word/vbaProject.bin']) {
    const temp = new Map(parts).set(k, new Uint8Array());
    expect(() => replyToWord(temp, one, author)).toThrow();
  }
  const orphan = new Map(parts);
  change(orphan, body, /<w:commentReference w:id="7"\/>/, '');
  expect(() => replyToWord(orphan, one, author)).toThrow();
  const invalid = new Map(parts);
  change(invalid, rels, 'Target="comments.xml"', 'Target="alt.xml"');
  expect(() => replyToWord(invalid, one, author)).toThrow();
  expect(source(parts, comments)).toBe(original);
  const notes = await readFeedback(bytes, 'docx');
  if (!('reviewId' in notes) || !notes.reviewId) throw Error('Missing version');
  const replies = { reviewId: notes.reviewId, items: one };
  await expect(editOffice(await reviewedWord('cross'), { replies })).rejects.toThrow('again');
  await expect(editOffice(bytes, { replies, cells: [] })).rejects.toThrow('alone');
  const layout = await readOffice(bytes, 0, undefined, { layout: true });
  await expect(
    editOffice(bytes, { replies: { ...replies, reviewId: layout.layoutId! } }),
  ).rejects.toThrow('again');
});
