import type { LayoutDifference } from './comparison';

const names: Record<LayoutDifference['key'], string> = {
  styleId: 'Style ID',
  align: 'Alignment',
  beforePt: 'Space before',
  afterPt: 'Space after',
  lineMultiple: 'Line spacing',
  lineAtLeastPt: 'Line spacing',
  lineExactPt: 'Line spacing',
  firstLineChars: 'First line',
  firstLinePt: 'First line',
  eastAsia: 'East Asian font',
  latin: 'Latin font',
  sizePt: 'Font size',
};
const alignment: Record<string, string> = {
  left: 'Left aligned',
  right: 'Right aligned',
  start: 'At start',
  end: 'At end',
  both: 'Justified',
  center: 'Centered',
  distribute: 'Distributed',
};

export function layoutChanges(changes: LayoutDifference[], t: (key: string) => string) {
  function display(key: LayoutDifference['key'], value: string | number | null) {
    if (value === null) return t('Mixed formatting');
    if (typeof value === 'string') return key === 'align' ? t(alignment[value] ?? value) : value;
    const amount = Number(value.toFixed(3));
    if (key === 'lineMultiple') return amount + '×';
    if (key === 'firstLineChars') return amount + ' ' + t('characters');
    const units = amount + ' ' + t('pt');
    if (key === 'lineAtLeastPt') return t('At least') + ' ' + units;
    if (key === 'lineExactPt') return t('Exactly') + ' ' + units;
    return units;
  }
  const result = new Map<string, { label: string; before: string; after: string }>();
  for (const { key, before, after } of changes) {
    const name = names[key];
    // A unit switch (e.g. 21 pt to 1.5×) is one visual change.
    const row = result.get(name) ?? { label: t(name), before: '—', after: '—' };
    if (before !== undefined) row.before = display(key, before);
    if (after !== undefined) row.after = display(key, after);
    result.set(name, row);
  }
  return [...result.values()];
}
