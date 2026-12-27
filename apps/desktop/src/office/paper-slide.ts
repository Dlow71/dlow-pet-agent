import type { PaperObject } from './figure-index';
import type { DraftSlide } from './defense-draft';
import type { Indexed, Task } from './document';
import { chooseWordTable } from './slide-tables';

const compact = (s: string) => s.replace(/\s+/gu, ' ').trim();

// A textual match in a paragraph never grants access to media. Ask the
// same worker used by the gallery to verify the exact object and caption
// again. Never fall back to another picture or an adjacent table.
export async function paperSlide(
  file: { name: string; bytes: Uint8Array },
  object: PaperObject,
  read: (job: Task) => Promise<Indexed>,
): Promise<DraftSlide> {
  const caption = compact(object.caption.text);
  const heading = compact(object.title);
  const draft = {
    title: heading.length <= 58 ? heading : '',
    points: [],
    takeaway: '',
    notes: heading.length <= 58 ? '' : heading,
    sources: [1],
  };
  const { name, bytes } = file;
  if (object.kind === 'table') {
    const { tables } = await read({ name, bytes, tables: true });
    const item = tables?.items.find((row) => row.paragraph === object.target);
    if (!item || compact(item.caption) !== caption)
      throw new Error(
        'This table could not be confirmed. Paste its visible cells into a slide instead.',
      );
    const table = chooseWordTable(item, name);
    // An excerpt may not support the full caption. Ask for its own title.
    if (!table.rows.length || !table.columns.length) draft.title = '';
    return { ...draft, table };
  }
  const { figures } = await read({
    name,
    bytes,
    figures: { kind: 'paragraph', paragraph: object.target },
  });
  const image = figures && 'image' in figures ? figures.image : undefined;
  if (
    !image?.origin ||
    image.origin.paragraph !== object.target ||
    compact(image.origin.caption) !== caption
  )
    throw new Error(
      'This figure could not be confirmed. Choose a visible PNG or JPEG on the slide.',
    );
  return { ...draft, picture: image };
}
