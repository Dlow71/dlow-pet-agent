import {
  pictureLimit,
  type SlidePicture,
} from '../../../../packages/contracts/src/defense-pictures';
import { wordFigures } from '../../../../packages/capabilities/src/word-figures';

export type Illustrated = SlidePicture & {
  width: number;
  height: number;
  origin?: { caption: string; paragraph: number };
};
export type Thumbnail = Illustrated & { position: number; paragraph: number };
export type FigureJob =
  | { kind: 'list' | 'select'; offset: number }
  | { kind: 'file' }
  | { kind: 'reading'; paragraphs: number[] }
  | { kind: 'paragraph'; paragraph: number };
export type FigureResult =
  { items: Thumbnail[]; total: number; skipped: boolean } | { image: Illustrated };

const rejected = () => new Error('Choose a PNG or JPEG up to 12 MiB and 40 megapixels.');
export function rasterInfo(input: Uint8Array) {
  if (input.length < 24 || input.length > 12 * 1024 * 1024) throw rejected();
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  function dimensions(width: number, height: number, type: SlidePicture['type']) {
    if (width < 1 || height < 1 || width * height > 40_000_000) throw rejected();
    return { width, height, type };
  }
  if (
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452
  )
    return dimensions(view.getUint32(16), view.getUint32(20), 'png');
  if (view.getUint16(0) === 0xffd8) {
    let i = 2;
    while (i + 9 < input.length) {
      if (input[i++] !== 255) break;
      while (input[i] === 255) i++;
      if (i + 8 >= input.length) break;
      const tag = input[i++];
      if (tag === 0xd9 || tag === 0xda) break;
      const size = view.getUint16(i);
      if (size < 2 || i + size > input.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(tag) && size >= 8)
        return dimensions(view.getUint16(i + 5), view.getUint16(i + 3), 'jpeg');
      i += size;
    }
  }
  throw rejected();
}

async function encode(bytes: Uint8Array, alt: string, size = 2048): Promise<Illustrated> {
  const { type } = rasterInfo(bytes);
  const raw = new Blob([new Uint8Array(bytes)], { type: 'image/' + type });
  // Redrawing the selected raster bakes in EXIF orientation, discards
  // metadata and keeps the image local. No paths or URLs cross IPC.
  const bitmap = await createImageBitmap(raw).catch(() => {
    throw rejected();
  });
  try {
    let scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
    for (let i = 0; i < 5; i++) {
      const width = Math.max(1, Math.round(bitmap.width * scale)),
        height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw rejected();
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, width, height);
      const file = await canvas.convertToBlob({ type: 'image/' + type, quality: 0.92 });
      if (file.size <= pictureLimit * 0.75) {
        const buffer = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (let j = 0; j < buffer.length; j += 16384)
          binary += String.fromCharCode(...buffer.subarray(j, j + 16384));
        return { data: btoa(binary), type, width, height, alt };
      }
      scale *= Math.min(0.82, Math.sqrt((pictureLimit * 0.68) / file.size));
    }
    throw rejected();
  } finally {
    bitmap.close();
  }
}
export async function slideImages(bytes: Uint8Array, job: FigureJob): Promise<FigureResult> {
  if (job.kind === 'file') return { image: await encode(bytes, '') };
  const page = wordFigures(
    bytes,
    job.kind === 'paragraph' || job.kind === 'reading' ? job : job.offset,
    job.kind === 'list' ? 6 : job.kind === 'reading' ? 3 : 1,
  );
  if (job.kind !== 'list' && job.kind !== 'reading') {
    if (!page.items[0])
      throw new Error(
        'This figure could not be confirmed. Choose a visible PNG or JPEG on the slide.',
      );
    const { bytes, caption, paragraph } = page.items[0];
    return { image: { ...(await encode(bytes, caption)), origin: { caption, paragraph } } };
  }
  const items: Thumbnail[] = [];
  let skipped = page.skipped;
  for (const entry of page.items) {
    try {
      const thumb = await encode(entry.bytes, entry.caption, job.kind === 'reading' ? 1152 : 360);
      items.push({ ...thumb, position: entry.position, paragraph: entry.paragraph });
    } catch {
      skipped = true;
    }
  }
  return { items, skipped, total: page.total };
}
