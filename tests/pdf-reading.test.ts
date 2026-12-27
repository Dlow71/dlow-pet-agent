import { expect, test } from 'bun:test';
import { pdfReadingText } from '../packages/capabilities/src/pdf-reading';

function run(str: string, x: number, fontName = 'fallback', y = 720) {
  return {
    str,
    dir: 'ltr',
    width: str.length * 12,
    height: 12,
    fontName,
    hasEOL: false,
    transform: [12, 0, 0, 12, x, y],
  };
}
const space = (x: number, width = 12) => ({ ...run(' ', x), width, height: 0 });
const original = (items: ReturnType<typeof run>[]) =>
  items.map((r) => r.str + (r.hasEOL ? '\n' : '')).join('');

test('font fallback runs in a Chinese title are readable without synthetic gaps or lost line boundaries', () => {
  const runs = [
    run('共享', 0),
    space(24, 24),
    run('分', 48),
    space(60),
    run('均', 72),
    run('单车', 24, 'title'),
    space(48),
    run('时', 60, 'title'),
  ];
  const end = { ...run('', 0), width: 0, hasEOL: true };
  expect(pdfReadingText([...runs, end, run('摘要', 0, 'main', 630)])).toBe('共享单车分时均\n摘要');
  expect(pdfReadingText([...runs, space(84, 150), run('05', 234, 'page', 721)])).toBe(
    '共享单车分时均 05',
  );
  expect(
    pdfReadingText([
      run('文', 12),
      run('论', 0, 'CJK'),
      space(24, 18),
      run('5.13', 42, 'Latin'),
      space(90, 600),
      run('05', 690, 'page', 721),
    ]),
  ).toBe('论文 5.13 05');
  expect(
    pdfReadingText([run('单', 0), run('时', 24), { ...run('车', 12, 'other'), hasEOL: true }]),
  ).toBe('单车时\n');
});

test('reading-order repair preserves normal gaps, independent columns, overprinting, rotated, RTL and separate lines', () => {
  const a = run('列甲', 0),
    b = run('列乙', 24, 'other');
  for (const items of [
    [a, space(24, 2), run('标题', 26, 'other')],
    [run('列甲', 360), b],
    [run('列甲', 32), b],
    [run('列甲', 60), run('列乙', 24, 'other', 740)],
    [{ ...run('列甲', 60), dir: 'rtl' }, b],
    [{ ...run('列甲', 60), transform: [0, 12, -12, 0, 60, 720] }, b],
    [{ ...run('列甲', 60), hasEOL: true }, b],
    [run('13', 42), run('21', 12, 'alternate')],
    [run('列甲', 58), run('列乙', 32)],
  ]) {
    expect(pdfReadingText(items)).toBe(original(items));
  }
  expect(pdfReadingText([run('乙', 12), { type: 'beginMarkedContent' }, run('甲', 0, 'alt')])).toBe(
    '乙甲',
  );
});
