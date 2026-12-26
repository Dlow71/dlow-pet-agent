import { test, expect } from 'bun:test';
import {
  sourceList,
  sourceSelection,
  sourceId,
  sourceInfo,
} from '../apps/desktop/src/office/source-list';
import { clipText, mergeNotes } from '../apps/desktop/src/office/note-merge';

const attachment = (assetId: string, name = 'sample.pdf') => ({ name, source: { assetId } });
const project = (path: string) => ({ name: path, source: { workspaceId: 'research', path } });

test('a source list distinguishes same-name files, reorders pins, filters working copies and ignores current', () => {
  const paper = project('draft.docx'),
    data = project('sample.pdf'),
    old = attachment('old');
  const items = sourceList(
    paper.source,
    [old, paper, data],
    [attachment('new'), old],
    [
      paper,
      data,
      project('~$draft.docx'),
      project('.git/draft.docx'),
      project('unsafe/../draft.docx'),
      project('a.txt'),
      project('other.zip'),
    ],
  );
  expect(items.size).toBe(4);
  expect(sourceSelection(items)).toEqual(['attachment:old', 'research:sample.pdf']);
  expect(sourceSelection(items, [])).toEqual([]);
  expect(sourceSelection(items, ['research:a.txt', 'attachment:new', 'missing'])).toEqual([
    'research:a.txt',
    'attachment:new',
  ]);
  expect(items.get(sourceId(data.source))?.pinned).toBe(true);
  const second = sourceList(old.source, [data, old], [old], [data, paper]);
  expect(sourceSelection(second)).toEqual(['research:sample.pdf']);
  expect(sourceSelection(second, sourceSelection(items))).toEqual(['research:sample.pdf']);
});

test('pinned imports keep their distinct content and copy labels without renaming the source', () => {
  const old = attachment('old'),
    next = attachment('new');
  const imported = {
    at: Date.now(),
    size: 2048,
    artifact: false,
    variant: 1,
    variants: 2,
    copy: 2,
    copies: 2,
  };
  const list = sourceList(project('thesis.docx').source, [old], [{ ...old, imported }, next], []);
  const first = list.get(sourceId(old.source))!;
  expect(first.name).toBe('sample.pdf');
  const identity = sourceInfo(first, (key) => key);
  expect(identity.shortName).toBe('sample.pdf · Content version 1/2 · Identical copy 2/2');
  expect(identity.byline).toContain('Conversation attachment');
  expect(identity.byline).toContain('2.0 KB');
  expect(sourceInfo(next, (key) => key).shortName).toBe('sample.pdf');
  expect(sourceInfo(project('folder/sample.pdf'), (key) => key).origin).toBe('Project file');
});

test('initial selection has at most twelve pins and includes a pinned older attachment outside recent assets', () => {
  const pins = Array.from({ length: 24 }, (_, i) =>
    i % 2 ? attachment(String(i)) : project('study-' + i + '.txt'),
  );
  const items = sourceList(attachment('1').source, pins, [], []);
  expect(items.size).toBe(23);
  const ids = sourceSelection(items);
  expect(ids).toHaveLength(12);
  expect(ids[0]).toBe('research:study-0.txt');
  expect(ids[11]).toBe('research:study-12.txt');
  expect(ids).not.toContain('attachment:1');
});

test('a notebook combines independent lines and additions, never guesses a conflicting value or truncates a draft', () => {
  const base = '[[样本量]]\n到访 120 人次\n\n[来源]';
  expect(mergeNotes(base, base + '\n我的笔记', base + '\n老师的意见')).toBe(
    base + '\n老师的意见\n我的笔记',
  );
  expect(mergeNotes(base, base.replace('120', '134'), base.replace('来源', '出处'))).toBe(
    '[[样本量]]\n到访 134 人次\n\n[出处]',
  );
  expect(mergeNotes(base, base.replace('120', '134'), base.replace('120', '125'))).toBeUndefined();
  expect(mergeNotes('a\nb', 'a\nx\nb', 'a\ny\nb')).toBeUndefined();
  expect(mergeNotes(base, base + 'A', '')).toBeUndefined();
  expect(mergeNotes(base, 'mine', 'mine')).toBe('mine');
  expect(mergeNotes('', 'x'.repeat(13000), 'y'.repeat(11000))).toBeUndefined();
  expect(mergeNotes('', 'source', 'data')).toBe('data\n\nsource');
  expect(mergeNotes('a\nb\nc', 'a\nx\nc', 'a\nb\nc\nd')).toBe('a\nx\nc\nd');
});

test('notebook excerpts retain a separately displayed formula result exactly once', () => {
  expect(clipText('表 · A1', '=SUM(B1:B4)', '1,200')).toBe('[表 · A1]\n=SUM(B1:B4)\n1,200');
  expect(clipText('论文 · ¶ 2', '受访者', '受访者')).toBe('[论文 · ¶ 2]\n受访者');
});
