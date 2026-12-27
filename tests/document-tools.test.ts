import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCapabilities } from '../packages/capabilities/src';
import {
  createOffice,
  editOffice,
  readOffice,
  readOfficeArchive,
} from '../packages/capabilities/src/office';
import { documentPage, plainTextPage } from '../packages/capabilities/src/document-page';
import { pdfTextPage } from '../packages/capabilities/src/pdf-feedback';
import { readProjectDocument } from '../packages/agent-adapter/src/workspace';
import {
  reviewedWord,
  reviewedPdf,
  noteText,
  replyText,
  marked,
  replacement,
} from '../packages/capabilities/test/review-documents';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});
async function localProject() {
  const base = await mkdtemp(join(tmpdir(), 'waven-doc-tools-'));
  const workspaceId = randomUUID();
  const saved = new Map<string, { bytes: Buffer; name: string }>();
  const approvals: string[] = [];
  let allowed = true;
  const cap = createCapabilities({
    enabled: { office: true, browser: false, computer: false, local: false },
    operationId: (id) => id,
    projectId: workspaceId,
    readProjectDocument: (path, signal) => readProjectDocument(base, path, signal),
    callHost: async (name, args) => {
      if (name === 'check_capability') {
        if (!allowed) throw new Error('Office disabled');
        if (args.workspaceId) approvals.push(String(args.workspaceId));
        return { allowed };
      }
      if (name === 'create_artifact') {
        const id = randomUUID();
        saved.set(id, {
          bytes: Buffer.from(String(args.dataBase64), 'base64'),
          name: String(args.name),
        });
        return { id, name: args.name, extension: String(args.name).split('.').pop() };
      }
      if (name === 'read_asset') {
        const asset = saved.get(String(args.assetId))!;
        return {
          asset: { name: asset.name, extension: asset.name.split('.').pop() },
          dataBase64: asset.bytes.toString('base64'),
        };
      }
      throw new Error('Unknown host call');
    },
  });
  cleanup.push(async () => {
    await cap.dispose();
    await rm(base, { recursive: true, force: true });
  });
  async function call(tool: string, params: Record<string, unknown>, signal?: AbortSignal) {
    const response = await cap.tools
      .find((t) => t.name === tool)!
      .execute(randomUUID(), params, signal);
    const first = response.content[0];
    if (first.type !== 'text') throw Error('Expected a text receipt');
    expect(response.structuredContent).toEqual(JSON.parse(first.text));
    return response.structuredContent as any;
  }
  return {
    base,
    workspaceId,
    approvals,
    call,
    saved,
    allow: (value: boolean) => (allowed = value),
    clear: cap.clearDocumentCache,
  };
}

test('narrow project searches keep exact positions and separate feedback threads from the body', async () => {
  const { base, workspaceId, approvals, call } = await localProject();
  await writeFile(join(base, 'notes.docx'), await reviewedWord());
  await writeFile(join(base, 'notes.pdf'), reviewedPdf());
  await writeFile(
    join(base, 'table.xlsx'),
    await createOffice({
      format: 'xlsx',
      title: 'Table',
      sheetName: '记录',
      rows: [
        ['样本', '总计'],
        ['未筛选', 128],
        ['自然增长', 738],
      ],
    }),
  );
  await writeFile(
    join(base, 'slides.pptx'),
    await createOffice({
      format: 'pptx',
      title: 'Slides',
      slides: [
        { title: '第一组', bullets: ['背景'] },
        { title: '第二组', bullets: ['自然增长'] },
      ],
    }),
  );
  await writeFile(join(base, 'data.csv'), '标题,数值\r\n不相关,3\r\n\r\n[.*]自然增长,738\n');
  const table = await call('read_file', { path: 'table.xlsx', query: '自然增长' });
  expect(table.blocks).toEqual([{ cell: 'A3', sheet: '记录', value: '自然增长' }]);
  expect(table.sourceBlocks).toBe(6);
  const slides = await call('read_file', { path: 'slides.pptx', query: '自然增长' });
  expect(slides.blocks).toMatchObject([
    { part: 'ppt/slides/slide2.xml', slide: 2, text: '自然增长' },
  ]);
  const lines = await call('read_file', { path: 'data.csv', query: '[.*]' });
  expect(lines.blocks).toEqual([{ line: 4, text: '[.*]自然增长,738' }]);
  for (const path of ['notes.docx', 'notes.pdf']) {
    const body = await call('read_file', { path, query: 'MONTHLY VISITS' });
    expect(body.blocks).toHaveLength(1);
    expect(body.blocks[0].text).toContain(marked);
    if (path.endsWith('docx')) expect(body.blocks[0].paragraph).toBe(1);
    else expect(body.blocks[0]).toMatchObject({ page: 1, line: 1, offset: 0 });
    expect(body.feedback.items).toEqual([]);
    expect(JSON.stringify(body)).not.toContain(noteText);
    const notes = await call('read_feedback', { path, query: 'student', version: body.version });
    expect(notes.sourceEntries).toBeGreaterThan(2);
    expect(notes.total).toBe(2);
    expect(notes.items).toMatchObject([
      { body: noteText, quote: marked },
      { body: replyText, parentId: notes.items[0].id },
    ]);
    expect(notes.nextCursor).toBeNull();
    expect(JSON.stringify(notes)).not.toContain('Hidden note');
    expect(JSON.stringify(notes)).not.toContain('Revise methods.');
    expect(JSON.stringify(notes)).not.toContain('已经确认。');
  }
  expect(approvals).toEqual(Array(7).fill(workspaceId));
});

test('long text pages and query snippets preserve locations, literal punctuation and surrogate pairs', () => {
  const text =
    'İ'.repeat(7) +
    '头'.repeat(3992) +
    '🧭Needle.*' +
    '远'.repeat(2000) +
    'needle.*' +
    '尾'.repeat(7000);
  const reads = [];
  let cursor: number | null = 0;
  while (cursor !== null) {
    const page = documentPage([{ text, paragraph: 2 }], cursor);
    reads.push(...page.blocks);
    cursor = page.nextCursor;
  }
  expect(reads.length).toBe(4);
  expect(reads.map((r) => r.text).join('')).toBe(text);
  for (const part of reads)
    expect(String(part.text)).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/);
  const hits = documentPage([{ text, paragraph: 2 }], 0, 'needle.*');
  expect(hits.totalBlocks).toBe(2);
  for (const hit of hits.blocks) {
    const start = (hit.fragment as { offset: number }).offset;
    expect(text.slice(start, start + String(hit.text).length)).toEqual(hit.text);
    expect(String(hit.text).length).toBeLessThan(400);
    expect(hit.paragraph).toBe(2);
  }
  expect(hits.blocks[0].text).toContain('🧭Needle.*');
  const pdf = pdfTextPage(
    {
      pages: ['unrelated\nirrelevant\r\n' + text + '\nprivate'],
      feedback: { format: 'pdf', entries: [] },
    },
    0,
    'needle.*',
  );
  expect(pdf.blocks).toHaveLength(2);
  expect(pdf.blocks[0].offset).toBe(
    'unrelated\nirrelevant\r\n'.length + (hits.blocks[0].fragment as any).offset,
  );
  expect(JSON.stringify(pdf)).not.toContain('private');
  const many = Array.from({ length: 165 }, (_, i) => ({ text: 'unit ' + i, paragraph: i }));
  expect(documentPage(many).nextCursor).toBe(100);
  expect(documentPage(many, 100).blocks).toEqual(many.slice(100));
  const source = Buffer.from('x'.repeat(11999) + '🍀');
  const first = plainTextPage(source, 'notes.md');
  expect(first.nextCursor).toBe(11999);
  expect(plainTextPage(source, 'notes.md', first.nextCursor!).text).toBe('🍀');
  for (const invalid of ['\n', 'a\nb', ' '.repeat(7), 'x'.repeat(161)])
    expect(() => documentPage([], 0, invalid)).toThrow();
  for (const invalid of [-1, Infinity, NaN, 1.2]) expect(() => documentPage([], invalid)).toThrow();
});

test('read_file checks return a compact versioned DOCX summary without names or source text', async () => {
  const { base, call } = await localProject();
  const path = 'anonymous.docx';
  await writeFile(join(base, path), await reviewedWord());
  const data = await call('read_file', { path, checks: true });
  expect(data.type).toBe('docx');
  expect(data.version).toHaveLength(24);
  expect(data.blocks).toBeUndefined();
  expect(data.checks.review).toMatchObject({ comments: 3, revisions: 2, replies: 1 });
  expect(data.checks.metadata.reviewAuthors).toBe(true);
  expect(JSON.stringify(data)).not.toMatch(/Reviewer B|monthly|Study draft/);
  await expect(call('read_file', { path, checks: true, query: 'word' })).rejects.toThrow(
    'checks alone',
  );
  await writeFile(join(base, path), await reviewedWord('cross'));
  await expect(call('read_file', { path, checks: true, version: data.version })).rejects.toThrow(
    'changed',
  );
});

test('a project source changed by another app cannot mix data across pages or silently change an edit', async () => {
  const { base, call, saved, clear, allow } = await localProject();
  const path = 'draft.docx';
  await writeFile(join(base, path), await reviewedWord());
  const input = {
    path,
    outputName: 'copy.docx',
    replacements: [{ find: marked, replace: replacement }],
  };
  const before = await call('read_feedback', { path });
  const external = await reviewedWord('cross');
  await writeFile(join(base, path), external);
  await expect(call('edit_office', input)).rejects.toThrow('changed');
  await expect(call('read_file', { path, cursor: 1 })).rejects.toThrow('changed');
  await expect(call('read_feedback', { path, version: before.version })).rejects.toThrow('changed');
  expect(saved.size).toBe(0);
  const fresh = await call('read_file', { path, query: 'first' });
  expect(fresh.version).not.toBe(before.version);
  expect(fresh.blocks[0].text).toContain('first');
  allow(false);
  await expect(call('read_file', { path })).rejects.toThrow('Office disabled');
  await expect(call('edit_office', input)).rejects.toThrow('Office disabled');
  allow(true);
  await expect(call('read_file', { path }, AbortSignal.abort())).rejects.toThrow();
  await expect(call('read_file', { path, assetId: 'both' })).rejects.toThrow('exactly one');
  await expect(call('edit_office', { ...input, outputName: 'copy.pdf' })).rejects.toThrow(
    'extension',
  );
  expect(saved.size).toBe(0);
  const output = await call('edit_office', { ...input, version: fresh.version });
  expect(output).toMatchObject({ originalPreserved: true, changes: 1 });
  expect(saved.size).toBe(1);
  const check = await call('read_feedback', { assetId: output.artifact.id, query: 'Student' });
  expect(check.items[0]).toMatchObject({ body: noteText, quote: replacement });
  expect(Buffer.compare(await readFile(join(base, path)), Buffer.from(external))).toBe(0);
  clear();
  await expect(call('edit_office', { ...input, version: before.version })).rejects.toThrow(
    'changed',
  );
  expect(saved.size).toBe(1);
});

test('ambiguous edits require a deliberate scope and untouched slide parts stay byte-identical', async () => {
  const source = await createOffice({
    format: 'pptx',
    title: 'Demo',
    slides: [
      { title: 'Same Same', bullets: ['Same'] },
      { title: 'Same', bullets: ['Unrelated'] },
    ],
  });
  const input = { find: 'Same', replace: 'New' };
  const part = 'ppt/slides/slide1.xml';
  for (const fields of [{}, { part }, { part, paragraph: 0 }]) {
    await expect(editOffice(source, { replacements: [{ ...input, ...fields }] })).rejects.toThrow(
      'More than one',
    );
  }
  await expect(editOffice(source, { replacements: [{ ...input, offset: 5 }] })).rejects.toThrow(
    'offset',
  );
  const single = await editOffice(source, {
    replacements: [{ ...input, part, paragraph: 0, offset: 5 }],
  });
  expect(single.changes).toBe(1);
  const next = await readOffice(single.bytes);
  expect((next.blocks as any[])[0].text).toBe('Same New');
  const original = await readOfficeArchive(source),
    updated = await readOfficeArchive(single.bytes);
  for (const [name, bytes] of original) if (name !== part) expect(updated.get(name)).toEqual(bytes);
  const all = await editOffice(source, { replacements: [{ ...input, all: true }] });
  expect(all.changes).toBe(4);
});

test('Pi can apply selected template properties to a versioned body paragraph and verify a separate Word attachment', async () => {
  const { base, call, saved, clear } = await localProject();
  const path = 'draft.docx',
    original = await reviewedWord();
  await writeFile(join(base, path), original);
  const school = 'template.docx';
  const template = await createOffice({
    format: 'docx',
    title: 'School',
    paragraphs: ['Sample paragraph'],
  });
  const index = await readOffice(template, 0, undefined, { layout: true });
  const set = {
    sizePt: 12,
    firstLineChars: 2,
    lineMultiple: 1.5,
    eastAsia: '宋体',
    latin: 'Times New Roman',
  };
  const schoolFile = await editOffice(template, {
    formatting: { layoutId: index.layoutId as string, groups: [{ paragraphs: [1], set }] },
  });
  await writeFile(join(base, school), schoolFile.bytes);
  const style = await call('read_file', { path: school, layout: true, query: 'Sample paragraph' });
  expect(style.layout.sections[0]).toMatchObject({ widthMm: 210, heightMm: 297 });
  const read = await call('read_file', { path, layout: true, query: 'monthly' });
  expect(read.blocks.length).toBe(1);
  expect(read.blocks[0].paragraph).toBe(1);
  const formatting = {
    layoutId: read.layoutId,
    groups: [{ paragraphs: [read.blocks[0].paragraph], set: style.blocks[0].format }],
  };
  const outputName = 'layout.docx';
  const applied = await call('edit_office', {
    path,
    version: read.version,
    outputName,
    formatting,
  });
  expect(applied.formattedParagraphs).toBe(1);
  const verified = await call('read_file', {
    assetId: applied.artifact.id,
    query: 'monthly',
    layout: true,
  });
  expect(verified.blocks[0].format).toMatchObject(set);
  expect(verified.blocks[0].text).toEqual(read.blocks[0].text);
  expect(await readFile(join(base, path))).toEqual(Buffer.from(original));
  expect(await readFile(join(base, school))).toEqual(Buffer.from(schoolFile.bytes));
  await expect(call('read_file', { path, layout: true, checks: true })).rejects.toThrow(
    'separately',
  );
  await writeFile(join(base, path), await reviewedWord('cross'));
  clear();
  await expect(call('edit_office', { path, outputName, formatting })).rejects.toThrow('version');
  expect(saved.size).toBe(1);
});

test('Pi can reply in a new DOCX only after reading the current review and always attributes its text to Waven', async () => {
  const { base, call, saved, clear } = await localProject();
  const path = 'review.docx',
    original = await reviewedWord('cross');
  await writeFile(join(base, path), original);
  const notes = await call('read_feedback', { path, query: '人次' });
  const same = await call('read_feedback', { path });
  expect(notes.reviewId).toBe(same.reviewId);
  expect(notes.reviewId).toMatch(/^comments-[a-f0-9]{24}$/);
  expect(notes.reviewId).not.toBe(notes.version);
  const replies = {
    reviewId: notes.reviewId,
    items: [{ commentId: notes.items[0].id, text: '第二段重核。' }],
  };
  const args = { path, outputName: 'with-replies.docx', replies };
  const result = await call('edit_office', args);
  expect(result).toMatchObject({ repliesAdded: 1, changes: 1, originalPreserved: true });
  expect(result.artifact.name).toBe(args.outputName);
  const again = await call('read_feedback', { assetId: result.artifact.id, query: '第二段重核' });
  expect(again.reviewId).not.toBe(notes.reviewId);
  expect(again.items.map((e: any) => e.body)).toEqual([noteText, replyText, replies.items[0].text]);
  expect(again.items[2]).toMatchObject({ parentId: notes.items[0].id, author: 'Waven' });
  expect(again.items[0].resolved).toBeFalsy();
  expect(await readFile(join(base, path))).toEqual(Buffer.from(original));
  await writeFile(join(base, path), await reviewedWord());
  clear();
  await expect(call('edit_office', args)).rejects.toThrow('again');
  expect(saved.size).toBe(1);
});

test('Pi targets the instructor’s marked phrase on the same source version, even with an identical table cell', async () => {
  const { base, call, saved } = await localProject();
  const path = 'review-copy.docx',
    source = await reviewedWord('table');
  await writeFile(join(base, path), source);
  const { version, reviewId, items } = await call('read_feedback', { path, query: '人次' });
  const commentId = items[0].id;
  const request = {
    path,
    version,
    reviewId,
    outputName: 'targeted.docx',
    replacements: [{ commentId, find: marked, replace: replacement }],
  };
  const result = await call('edit_office', request);
  expect(result).toMatchObject({
    editedCommentIds: [commentId],
    changes: 1,
    originalPreserved: true,
  });
  const assetId = result.artifact.id;
  const edited = await call('read_feedback', { assetId });
  expect(edited.items.find((e: any) => e.id === commentId).quote).toBe(replacement);
  const other = await call('read_file', { assetId, query: marked });
  expect(other.blocks.filter((b: any) => b.table === 1)).toHaveLength(1);
  const { path: removedPath, version: removedVersion, ...out } = request;
  await expect(call('edit_office', { ...out, assetId })).rejects.toThrow('reviewId');
  expect(saved.size).toBe(1);
  expect(await readFile(join(base, path))).toEqual(Buffer.from(source));
});
