import { fitsReviewScope } from '../../../../packages/contracts/src/office';
import type { Slice } from './document';

type Conflict = { previous: Slice; incoming: Slice };
export type ScopeChange = { base: Slice[]; next: Slice[]; conflicts: Conflict[] };

function same(a: Slice, b: Slice) {
  return a.offset === b.offset && a.text === b.text && a.editable === b.editable;
}

// A patch has one target per passage. Stage a whole request, including its
// references, before replacing any selected range or changing edit permission.
export function prepareScope(base: Slice[], additions: Slice[]): ScopeChange {
  if (!additions.length) throw new Error('Select text first');
  const batch = new Map<string, Slice>();
  for (const item of additions) {
    const other = batch.get(item.key);
    if (other && !item.external && !same(other, item))
      throw new Error('Choose one range per passage in a single review');
    batch.set(item.key, item);
  }
  const updated = new Map(base.map((s) => [s.key, s]));
  const conflicts: Conflict[] = [];
  for (const incoming of batch.values()) {
    const previous = updated.get(incoming.key);
    if (previous && !incoming.external && !same(previous, incoming))
      conflicts.push({ previous, incoming });
    updated.set(incoming.key, incoming);
  }
  const next = [...updated.values()];
  const images = next.filter((p) => p.image);
  if (images.length > 3 || images.reduce((sum, p) => sum + p.image!.length, 0) > 3_000_000)
    throw new Error('Remove a crop or select a smaller region');
  if (next.length > 80 || next.filter((p) => p.editable).length > 24 || !fitsReviewScope(next))
    throw new Error('Selection too large');
  return { base, next, conflicts };
}

export function scopeContext(text: string, selection: Slice) {
  const { offset, text: selected } = selection;
  if (text.slice(offset, offset + selected.length) !== selected) return { before: '', after: '' };
  // Context only, never sent. Include enough on both sides to distinguish
  // a repeated phrase without cutting a surrogate pair at the outer edges.
  const before = Array.from(text.slice(Math.max(0, offset - 30), offset));
  const after = Array.from(text.slice(offset + selected.length, offset + selected.length + 30));
  return {
    before: (before.length > 12 ? '…' : '') + before.slice(-12).join(''),
    after: after.slice(0, 12).join('') + (after.length > 12 ? '…' : ''),
  };
}
