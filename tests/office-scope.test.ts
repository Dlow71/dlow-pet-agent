import { expect, test } from 'bun:test';
import { prepareScope, scopeContext } from '../apps/desktop/src/office/review-scope';
import type { Slice } from '../apps/desktop/src/office/document';

const item = (key: string, text: string, offset = 0, editable = true): Slice => ({
  key,
  label: key,
  text,
  offset,
  editable,
});

test('a conflicting selection does not silently drop any part of a batch or promote a reference', () => {
  const source = item('1', '到访', 1, false);
  const other = { ...item('note', '研究口径', 0, false), external: 'note' };
  const base = [source, other];
  const second = item('1', '到访', 6);
  const extra = item('2', '数据复核');
  const staged = prepareScope(base, [second, extra]);
  expect(staged.conflicts).toEqual([{ previous: source, incoming: second }]);
  expect(staged.base).toBe(base);
  expect(base).toEqual([item('1', '到访', 1, false), other]);
  expect(staged.next).toEqual([second, other, extra]);
  expect(prepareScope(base, [source, extra]).conflicts).toEqual([]);
  expect(prepareScope(base, [{ ...source, editable: true }]).conflicts.length).toBe(1);
  expect(prepareScope(base, [{ ...source, offset: 6 }]).conflicts.length).toBe(1);
});

test('a batch needs one unambiguous range per paragraph and must fit before a choice is offered', () => {
  const first = item('1', 'new');
  expect(prepareScope([], [first, first]).next).toEqual([first]);
  expect(() => prepareScope([], [first, item('1', 'other')])).toThrow('one range');
  expect(() => prepareScope([first], [item('1', 'x'.repeat(12001))])).toThrow('too large');
  expect(() =>
    prepareScope(
      [first],
      Array.from({ length: 24 }, (_, i) => item(String(i + 2), 'x')),
    ),
  ).toThrow('too large');
  const crops = Array.from({ length: 3 }, (_, i) => ({
    ...item('image' + i, 'figure', 0, false),
    image: 'i'.repeat(1_000_001),
  }));
  expect(() => prepareScope([], crops)).toThrow('smaller region');
});

test('a preview shows both sides of a repeated phrase without changing the selected payload', () => {
  const text = '🚲'.repeat(20) + '第一次到访，再次到访。' + '📚'.repeat(20);
  const before = item('1', '到访', text.indexOf('到访'));
  const after = item('1', '到访', text.lastIndexOf('到访'));
  expect(scopeContext(text, before).after).toStartWith('，再次到访。');
  expect(scopeContext(text, after).before).toEndWith('第一次到访，再次');
  expect(JSON.stringify(scopeContext(text, before))).not.toMatch(/\\ud[89a-f]/i);
  expect(after.text).toBe('到访');
  expect(scopeContext('other version', before)).toEqual({ before: '', after: '' });
});
