import { imageSize } from 'image-size';
import {
  deskFormat,
  fitsReviewScope,
  reviewPassages,
  type Passage,
} from '../../../packages/contracts/src/office';
import { assert, hash } from './util';

export function reviewImage(value: string) {
  const bytes = Buffer.from(value, 'base64');
  const { type, width, height } = imageSize(bytes);
  assert(
    type === 'jpg' &&
      width &&
      height &&
      width <= 1600 &&
      height <= 1600 &&
      bytes.at(-2) === 255 &&
      bytes.at(-1) === 217,
    'Invalid review image',
  );
  return bytes;
}

// Pass only displayed data to a local attachment. Browser selection handles,
// workspace paths, the draft prompt and the underlying file stay out of it.
export function excerptFiles(name: string, selection: Passage[] | undefined, zh: boolean) {
  const format = deskFormat(name);
  assert(format && selection, 'Invalid review data');
  const passages = reviewPassages({ format, passages: selection });
  assert(fitsReviewScope(passages), 'Invalid review data');
  const lines = [
    zh ? '文档摘录 · 仅包含所选片段' : 'Document excerpts · selected passages only',
    name,
  ];
  const images: { name: string; bytes: Buffer }[] = [];
  for (const [index, p] of passages.entries()) {
    const kind = p.editable ? (zh ? '原文' : 'Original') : zh ? '参考' : 'Reference';
    lines.push('', `[${index + 1}] ${kind} · ${p.label}`, p.text);
    if (p.display) lines.push((zh ? '显示值 · ' : 'Displayed value · ') + p.display);
    if (p.image) {
      const bytes = reviewImage(p.image);
      const image = (zh ? '截图' : 'Crop') + `-${index + 1}-${hash(bytes).slice(0, 8)}.jpg`;
      images.push({ name: image, bytes });
      lines.push((zh ? '附图 · ' : 'Image · ') + image);
    }
  }
  const bytes = Buffer.from(lines.join('\n') + '\n', 'utf8');
  const file = [...name.replace(/\.[^.]*$/, '')].slice(0, 42).join('');
  const title = (zh ? '摘录 · ' : 'Excerpts · ') + file + ' · ' + hash(bytes).slice(0, 8) + '.txt';
  return [{ name: title, bytes }, ...images];
}
