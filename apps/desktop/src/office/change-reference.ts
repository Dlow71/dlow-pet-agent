import { difference, type Change } from './comparison';
import type { ComparedVersion, Slice } from './document';
import { layoutChanges } from './layout-changes';

export function visibleDelta(before: string, after: string) {
  const { prefix, removed, inserted, suffix } = difference(before, after);
  return {
    start: prefix.length > 100 ? '…' + Array.from(prefix).slice(-90).join('') : prefix,
    end: suffix.length > 100 ? Array.from(suffix).slice(0, 90).join('') + '…' : suffix,
    removed,
    inserted,
    folded: prefix.length > 100 || suffix.length > 100,
  };
}

export function paragraphPreview(text: string) {
  return text.length < 45 ? text : Array.from(text.slice(0, 110)).slice(0, 42).join('') + '…';
}

type Current = { checksum: string; base: string };

// Neither paragraph labels nor array positions alone identify a change in
// another pair of files. These identifiers never enter the model context.
export function changeKey(current: Current, version: ComparedVersion, index: number) {
  const source =
    typeof version === 'string'
      ? [version, version === 'base' ? current.base : '']
      : [version.id, version.checksum];
  return 'change-' + JSON.stringify([current.checksum, source, index]);
}

export function changeReference(
  current: Current,
  version: ComparedVersion,
  index: number,
  change: Change,
  label: string,
  t: (key: string) => string,
  language: string,
): Slice | undefined {
  const { kind, before, after, formatting, result, previousResult } = change;
  const source =
    version === 'origin'
      ? t('Original file')
      : version === 'base'
        ? t('Initial file')
        : new Date(version.created).toLocaleString(language);
  const lines = [source + ' → ' + t('Working copy')];
  // Keep omitted context private. Never silently attach the folded part
  // of a paragraph, and never truncate the actual change.
  if (kind === 'result') {
    if (after) lines.push(after);
  } else if (kind !== 'formatted') {
    let oldText = before,
      newText = after;
    if (before && after && before.length + after.length <= 24000) {
      const { start, end, removed, inserted } = visibleDelta(before, after);
      oldText = start + removed + end;
      newText = start + inserted + end;
    }
    if (oldText !== undefined) lines.push(t('Before change') + '\n' + oldText);
    if (newText !== undefined) lines.push(t('After change') + '\n' + newText);
  }
  for (const row of layoutChanges(formatting ?? [], t))
    lines.push(row.label + ' · ' + row.before + ' → ' + row.after);
  if (kind === 'formatted' && after) lines.push(paragraphPreview(after));
  if (previousResult !== undefined || result !== undefined)
    lines.push(t('Displayed value') + ' · ' + (previousResult ?? '—') + ' → ' + (result ?? '—'));
  const text = lines.join('\n');
  if (
    text.length > 12000 ||
    label.length > 300 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(label + text)
  )
    return;
  return {
    key: changeKey(current, version, index),
    offset: 0,
    label,
    text,
    editable: false,
    external: current.checksum,
    comparison: { version, index },
  };
}
