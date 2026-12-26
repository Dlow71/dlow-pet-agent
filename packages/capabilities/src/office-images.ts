import { imageSize } from 'image-size';
import { posix } from 'node:path';
import { elements, parse } from './office-xml';

export type PictureSource = (assetId: string) => Promise<{ extension: string; bytes: Uint8Array }>;
export type Picture = { type: 'png' | 'jpg'; data: Buffer; width: number; height: number };
export type Figure = { imageAssetId: string; alt?: string };

const maxBytes = 8 * 1024 * 1024;
export function pictureLoader(source?: PictureSource) {
  const cache = new Map<string, Picture>();
  let total = 0,
    pixels = 0,
    count = 0;
  return async ({ imageAssetId: id, alt }: Figure) => {
    if (!source || typeof id !== 'string' || !id || id.length > 200 || ++count > 12)
      throw new Error('Use up to 12 pictures from PNG or JPEG attachments by imageAssetId');
    if (
      alt !== undefined &&
      (typeof alt !== 'string' || alt.length > 320 || /[\x00-\x1f]/.test(alt))
    )
      throw new Error('Use a short, single-line description of the picture');
    let picture = cache.get(id);
    if (!picture) {
      const { bytes, extension } = await source(id);
      const type = extension === 'jpeg' ? 'jpg' : extension;
      if (!['png', 'jpg'].includes(type) || bytes.byteLength < 24 || bytes.byteLength > maxBytes)
        throw new Error('Use a PNG or JPEG attachment up to 8 MiB');
      const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const meta = imageSize(data);
      if (
        meta.type !== type ||
        !meta.width ||
        !meta.height ||
        meta.width * meta.height > 40000000 ||
        (type === 'png'
          ? data.toString('ascii', data.length - 8, data.length - 4) !== 'IEND'
          : data.readUInt16BE(data.length - 2) !== 0xffd9)
      )
        throw new Error('Use a complete PNG or JPEG up to 40 megapixels');
      if (meta.orientation && meta.orientation !== 1)
        throw new Error('Save this photo upright without EXIF rotation before inserting it');
      picture = { data, type: type as Picture['type'], width: meta.width, height: meta.height };
      cache.set(id, picture);
    }
    total += picture.data.length;
    pixels += picture.width * picture.height;
    if (total > maxBytes || pixels > 120000000)
      throw new Error('Reduce the size or number of attached pictures');
    return picture;
  };
}

export function fitPicture(pic: Picture, width: number, height: number) {
  const k = Math.min(width / pic.width, height / pic.height);
  return { width: pic.width * k, height: pic.height * k };
}

// Verify that each inline picture in a newly generated file refers to the
// requested bytes on that page. Do not follow external targets.
export function verifyPictures(parts: Map<string, Uint8Array>, part: string, expected: Picture[]) {
  const folder = posix.dirname(part);
  const fail = () => new Error('Embedded picture failed verification');
  const rels = parts.get(posix.join(folder, '_rels', posix.basename(part) + '.rels'));
  const bytes = parts.get(part);
  if (!rels || !bytes) throw fail();
  const ns = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const map = new Map<string, Uint8Array>();
  for (const rel of elements(parse(rels), '*', 'Relationship')) {
    if (rel.getAttribute('Type') !== ns + '/image') continue;
    const id = rel.getAttribute('Id');
    const target = posix.normalize(posix.join(folder, rel.getAttribute('Target') ?? ''));
    const media = parts.get(target);
    if (
      !id ||
      !media ||
      !/^(word|ppt)\/media\/[^/]+$/.test(target) ||
      map.has(id) ||
      (rel.getAttribute('TargetMode') || 'Internal') !== 'Internal'
    )
      throw fail();
    map.set(id, media);
  }
  const references = elements(
    parse(bytes),
    'http://schemas.openxmlformats.org/drawingml/2006/main',
    'blip',
  );
  if (references.length !== expected.length) throw fail();
  for (const [i, ref] of references.entries()) {
    const data = map.get(ref.getAttributeNS(ns, 'embed') ?? '');
    if (!data || !expected[i].data.equals(data)) throw fail();
  }
}
