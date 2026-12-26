import { expect, test } from 'bun:test';
import { readOfficeArchive } from '../packages/capabilities/src/office';
import { inspectSubmission } from '../packages/capabilities/src/word-checks';
import { reviewedWord } from '../packages/capabilities/test/review-documents';
const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const strict = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
const xml = (body: string, ns = w) =>
  Buffer.from(`<w:document xmlns:w="${ns}"><w:body>${body}</w:body></w:document>`);

test('submission checks count threads, revisions and identity sources without returning any names', async () => {
  const parts = await readOfficeArchive(await reviewedWord());
  parts.set(
    'docProps/core.xml',
    Buffer.from(
      '<core xmlns:d="urn:doc"><d:creator>Private Student Name</d:creator><lastModifiedBy>Editor</lastModifiedBy></core>',
    ),
  );
  parts.set(
    'docProps/app.xml',
    Buffer.from('<props><Company>Research Institute</Company></props>'),
  );
  parts.set(
    'word/settings.xml',
    Buffer.from(`<w:settings xmlns:w="${w}"><w:trackRevisions/></w:settings>`),
  );
  const original = Buffer.from(parts.get('word/document.xml')!);
  const { summary } = inspectSubmission(parts);
  expect(summary.metadata).toEqual({
    creator: true,
    lastEditor: true,
    organization: true,
    reviewAuthors: true,
    people: false,
  });
  expect(summary.review).toEqual({
    comments: 3,
    replies: 1,
    resolved: 1,
    revisions: 2,
    trackChanges: true,
  });
  expect(summary.partial).toBe(false);
  expect(JSON.stringify(summary)).not.toMatch(
    /Reviewer B|Private Student|Research Institute|monthly|Study draft/,
  );
  expect(Buffer.from(parts.get('word/document.xml')!)).toEqual(original);
});

test('split field instructions, nested results and cross-story bookmarks are checked without evaluation', () => {
  const doc = xml(
    `<w:p><w:fldSimple w:instr="TOC \\o &quot;1-3&quot;"/></w:p>
 <w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> PAGE</w:instrText></w:r>
 <w:r><w:instrText>REF &quot;private bookmark&quot; \\h</w:instrText></w:r>
 <w:r><w:fldChar w:fldCharType="separate"/><w:t>错误! 未找到引用源。</w:t></w:r>
 <w:fldSimple w:instr="SEQ Figure"/><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
 <w:p><w:del w:id="1"><w:fldSimple w:instr="REF DeletedTarget"/></w:del>
 <w:bookmarkStart w:name="valid" w:id="4"/><w:r><w:t>Table</w:t></w:r><w:bookmarkEnd w:id="4"/></w:p>`,
    strict,
  );
  const parts = new Map([
    ['word/document.xml', doc],
    [
      'word/header1.xml',
      xml('<w:p><w:fldSimple w:instr="PAGE"/><w:fldSimple w:instr=" REF VALID "/></w:p>'),
    ],
    [
      'word/settings.xml',
      Buffer.from(`<w:settings xmlns:w="${w}"><w:trackRevisions w:val="off"/></w:settings>`),
    ],
  ]);
  const { summary } = inspectSubmission(parts);
  expect(summary.fields).toEqual({ contents: 1, references: 2, sequences: 1, pages: 1 });
  expect(summary.review.trackChanges).toBe(false);
  expect(summary.fieldChecks).toMatchObject({ missingBookmarks: 1, errorText: 1 });
  expect(summary.fieldChecks.positions[0]).toEqual({ part: 'word/document.xml', paragraph: 2 });
  expect(JSON.stringify(summary)).not.toContain('private bookmark');
  expect(summary.partial).toBe(false);
});
test('font warnings consider used style ancestry, explicit faces and embedded fonts, never unused styles', () => {
  const parts = new Map([
    [
      'word/document.xml',
      xml(`<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r>
 <w:rPr><w:rFonts w:eastAsia="PingFang SC" w:ascii="Embedded"/></w:rPr><w:t>题目</w:t></w:r></w:p>`),
    ],
    [
      'word/styles.xml',
      Buffer.from(`<w:styles xmlns:w="${w}">
 <w:style w:styleId="Unused"><w:rPr><w:rFonts w:ascii="Unused"/></w:rPr></w:style>
 <w:style w:styleId="Title"><w:basedOn w:val="Base"/></w:style>
 <w:style w:styleId="Base"><w:basedOn w:val="Title"/><w:rPr><w:rFonts w:ascii="Times New Roman"/></w:rPr></w:style></w:styles>`),
    ],
    [
      'word/fontTable.xml',
      Buffer.from(
        `<w:fonts xmlns:w="${w}"><w:font w:name="Embedded"><w:embedRegular/></w:font></w:fonts>`,
      ),
    ],
  ]);
  const result = inspectSubmission(parts);
  expect(result.fonts).toEqual(['PingFang SC', 'Times New Roman']);
  expect(result.summary.explicitFontFamilies).toBe(3);
  expect(JSON.stringify(result.summary)).not.toContain('PingFang');
  parts.set('docProps/core.xml', Buffer.from('<!DOCTYPE root><root/>'));
  expect(inspectSubmission(parts).summary.partial).toBe(true);
});

test('unclosed fields and oversized property files cannot produce an all-clear', () => {
  const parts = new Map([
    ['word/document.xml', xml('<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>')],
  ]);
  expect(inspectSubmission(parts).summary.partial).toBe(true);
  parts.set('word/document.xml', xml('<w:p/>'));
  parts.set('word/styles.xml', Buffer.alloc(4 * 1024 * 1024 + 1));
  expect(inspectSubmission(parts).summary.partial).toBe(true);
});
