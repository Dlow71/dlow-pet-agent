import { expect, test } from 'bun:test';
import {
  changeKey,
  changeReference,
  visibleDelta,
} from '../apps/desktop/src/office/change-reference';
import { type Change } from '../apps/desktop/src/office/comparison';
import { prepareScope } from '../apps/desktop/src/office/review-scope';
import { reviewPassages, reviewChange, type OfficeVersion } from '../packages/contracts/src/office';

const current = { base: 'private-base', checksum: 'private-working' };
const version: OfficeVersion = {
  id: 'private-id',
  base: 'private-old',
  checksum: 'private-prev',
  kind: 'manual',
  created: 1700000000000,
  size: 123456,
};
const quote = (c: Change) => changeReference(current, version, 3, c, c.label, (s) => s, 'en')!;
test('change references keep exact edits and displayed context, excluding folded text and local IDs', () => {
  const start = 'secret header' + '🪼'.repeat(127);
  const end = '书'.repeat(188) + 'secret tail';
  const c: Change = {
    kind: 'edited',
    label: '¶ 23',
    before: start + '200人' + end,
    after: start + '150人次' + end,
  };
  const shown = visibleDelta(c.before!, c.after!);
  const s = quote(c);
  expect(s.editable).toBe(false);
  expect(s.text).toContain('…' + '🪼'.repeat(90) + '200人' + '书'.repeat(90) + '…');
  expect(s.text).toContain(shown.start + shown.inserted + shown.end);
  expect(s.text).not.toContain('secret');
  expect(s.text).not.toContain('\ufffd');
  const passages = reviewPassages({ format: 'docx', passages: [s] });
  expect(passages).toEqual([{ text: s.text, label: s.label, editable: false }]);
  expect(JSON.stringify(passages)).not.toContain('private');
  expect(() =>
    reviewChange(
      { format: 'docx', language: 'en', passages, instruction: 'Explain' },
      { id: 1, before: s.text, after: 'different', reason: 'rewrite', sources: [] },
    ),
  ).toThrow();
  expect(quote({ ...c, after: 'A'.repeat(12001) })).toBeUndefined();
});
test('version, source and position separate two changes even when their wording is identical', () => {
  const a = quote({ kind: 'removed', label: '¶ 1', before: 'same' });
  const b = { ...a, key: changeKey(current, 'origin', 3) };
  const c = { ...a, key: changeKey(current, version, 4) };
  const d = { ...a, key: changeKey(current, 'base', 3) };
  expect(prepareScope([a, b], [c, d, a]).next).toEqual([a, b, c, d]);
  expect(changeKey({ ...current, base: 'replaced' }, 'base', 3)).not.toBe(d.key);
  expect(changeKey({ ...current, checksum: 'modified' }, version, 3)).not.toBe(a.key);
  expect(a.text).toContain('Before change\nsame');
  expect(a.text).not.toContain('After change');
  const added = quote({ kind: 'added', notes: true, label: 'Notes 4', after: 'New note' });
  expect(added.text).toContain('After change\nNew note');
  expect(added.text).not.toContain('Before change');
});
test('format-only and recalculation-only references describe the actual delta', () => {
  const style = quote({
    kind: 'formatted',
    label: '¶ 9',
    after: '文'.repeat(80) + 'hidden',
    formatting: [
      { key: 'lineExactPt', before: 21 },
      { key: 'lineMultiple', after: 1.5 },
      { key: 'sizePt', before: 11.5, after: 12 },
    ],
  });
  expect(style.text).toContain('Line spacing · Exactly 21 pt → 1.5×');
  expect(style.text).toContain('Font size · 11.5 pt → 12 pt');
  expect(style.text).not.toContain('hidden');
  expect(style.text).not.toContain('After change');
  const cell = quote({
    kind: 'result',
    label: 'Sheet1!C3',
    before: '=B3-A3',
    after: '=B3-A3',
    previousResult: '0',
    result: '150',
  });
  expect(cell.text).toContain('=B3-A3\nDisplayed value · 0 → 150');
  expect(cell.text).not.toContain('Before change');
});
