import type { FeedbackEntry, PageRegion } from '../../../../packages/contracts/src/feedback';

// Some exporters pin several sticky notes to exactly the same rectangle.
// Keep one keyboard target per overlapping stack and cycle through its notes.
export function markStacks(entries: FeedbackEntry[], page: number) {
  const groups = new Map<string, FeedbackEntry[]>();
  for (const e of entries) {
    if (e.parentId || e.pdf?.page !== page || !e.pdf.bounds) continue;
    const key = e.pdf.bounds.map((x) => Math.round(x * 10000)).join('/');
    const group = groups.get(key) ?? [];
    group.push(e);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export type Bounds = NonNullable<PageRegion['bounds']>;
/** Include a small border for stroke ends. Large annotations may enclose
 * unrelated content, so their area must be chosen by hand. */
export function visualCrop(entry?: FeedbackEntry): Bounds | undefined {
  if (!entry?.visual || !entry.pdf?.bounds) return;
  const [x, y, width, height] = entry.pdf.bounds;
  if (width * height > 0.25 || width <= 0 || height <= 0) return;
  const left = Math.max(0, x - 0.012);
  const top = Math.max(0, y - 0.009);
  return [left, top, Math.min(1, x + width + 0.012) - left, Math.min(1, y + height + 0.009) - top];
}

export function rotateBounds(bounds: Bounds, turns: number): Bounds {
  const [x, y, w, h] = bounds;
  switch (((turns % 4) + 4) % 4) {
    case 1:
      return [1 - y - h, x, h, w];
    case 2:
      return [1 - x - w, 1 - y - h, w, h];
    case 3:
      return [y, 1 - x - w, h, w];
    default:
      return bounds;
  }
}

export function cropImage(source: HTMLCanvasElement, bounds: Bounds) {
  const [l, t, w, h] = bounds;
  const left = Math.max(0, Math.ceil(l * source.width)),
    top = Math.max(0, Math.ceil(t * source.height));
  const width = Math.min(source.width, Math.floor((l + w) * source.width)) - left;
  const height = Math.min(source.height, Math.floor((t + h) * source.height)) - top;
  if (width < 12 || height < 12) throw new Error('Select a larger region');
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const crop = document.createElement('canvas');
  crop.width = Math.round(width * scale);
  crop.height = Math.round(height * scale);
  const ctx = crop.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Invalid review image');
  ctx.drawImage(source, left, top, width, height, 0, 0, crop.width, crop.height);
  for (const quality of [0.92, 0.8, 0.65]) {
    const image = crop.toDataURL('image/jpeg', quality).split(',')[1];
    if (image && image.length <= 1_500_000) return image;
  }
  throw new Error('Select a smaller region');
}
