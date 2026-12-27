import { unzipSync, zipSync } from 'fflate';
import {
  inspectWord,
  moveEndsToReferences,
  patchMarkedText,
} from '../../../../packages/capabilities/src/word-feedback';
import {
  isRevision,
  type DocumentFeedback,
  type FeedbackEntry,
} from '../../../../packages/contracts/src/feedback';
import { wordParagraph, type Piece, type Task } from './document';

const body = 'word/document.xml';
const unsafe = () => new Error('Could not preserve review marks');
type WordReview = ReturnType<typeof inspectWord>;

export async function saveReplies(data: Uint8Array, replies: NonNullable<Task['replies']>) {
  const { replyToWord } = await import('../../../../packages/capabilities/src/word-replies');
  const seen = new Set<string>();
  let size = 0;
  if (data.length > 24 * 1024 * 1024) throw unsafe();
  const files = unzipSync(data, {
    filter(entry) {
      if (
        seen.size >= 2000 ||
        entry.name.startsWith('/') ||
        entry.name.includes('\\') ||
        entry.name.split('/').includes('..') ||
        entry.name.includes('\0') ||
        entry.originalSize > 24 * 1024 * 1024 ||
        seen.has(entry.name) ||
        (size += entry.originalSize) > 96 * 1024 * 1024
      )
        throw unsafe();
      seen.add(entry.name);
      return true;
    },
  });
  const changed = replyToWord(new Map(Object.entries(files)), replies.items, replies.author);
  const out = zipSync(Object.fromEntries(changed), { level: 6 });
  if (out.length > 24 * 1024 * 1024) throw unsafe();
  return out;
}

export function reviewXml(bytes: Uint8Array, includeStyles = false) {
  let size = 0;
  const xml = unzipSync(bytes, {
    filter(entry) {
      if ((size += entry.originalSize) > 96 * 1024 * 1024) throw unsafe();
      if (includeStyles && entry.name === 'word/styles.xml') return true;
      return (
        /^(?:word\/_rels\/document\.xml\.rels|(?:.*\/)?[^/]+\.xml)$/i.test(entry.name) &&
        !/^(?:word\/(?:theme\/|fonts\/|charts\/|media\/|styles|fontTable|settings|numbering)|docProps\/)/i.test(
          entry.name,
        )
      );
    },
  });
  return new Map(Object.entries(xml));
}

export function reviewParts(bytes: Uint8Array, onlyFeedback = true) {
  return inspectWord(reviewXml(bytes), onlyFeedback);
}

// Dense reviews spend most of a save re-serializing untouched anchors.
export function saveSimpleReview(bytes: Uint8Array, edited: Map<string, string>) {
  if (bytes.length > 4 * 1024 * 1024) return;
  const archive = unzipSync(bytes);
  const patched = patchMarkedText(archive[body], edited);
  if (!patched) return;
  archive[body] = patched;
  return zipSync(archive);
}

// CommentReferences appear as field atoms in the editor. Do not unlock paragraphs
// containing fields, pictures, prior revisions, overlapping or cross-paragraph ranges.
export function allowCommentEdits(review: WordReview, pieces: Piece[]) {
  const lines = review.stories.get(body);
  if (!lines || review.feedback.partial || lines.length !== pieces.length) return;
  const groups = new Map<number, FeedbackEntry[]>();
  const blocked = new Set<number>();
  for (const entry of review.feedback.entries) {
    const a = entry.word;
    if (!a || a.part !== body) continue;
    if (a.paragraph !== a.endParagraph) {
      for (let n = a.paragraph; n <= a.endParagraph; n++) blocked.add(n);
      continue;
    }
    const entries = groups.get(a.paragraph) ?? [];
    entries.push(entry);
    groups.set(a.paragraph, entries);
  }
  for (const [n, entries] of groups) {
    const line = lines[n - 1],
      p = wordParagraph(pieces, n);
    if (
      blocked.has(n) ||
      !p ||
      !line ||
      p.at.kind !== 'docx' ||
      p.at.story !== 'body' ||
      line.revised ||
      line.contents ||
      !line.refs.length ||
      line.refs.length !== p.text.split('\ufffc').length - 1 ||
      !line.refs.every((pos) => p.text[pos] === '\ufffc') ||
      p.text.replaceAll('\ufffc', '') !== line.text
    )
      continue;
    const ranges: { offset: number; length: number; ids: string[] }[] = [];
    for (const e of entries) {
      if (e.kind !== 'comment' || e.parentId || !e.quote || e.clipped) continue;
      const { offset, endOffset } = e.word!;
      // A reference in the selection, a nested mark, or an ambiguous overlap
      // would require guessing how to reattach a different reviewer's text.
      const attached = entries.filter((other) => {
        const w = other.word!;
        return w.offset === offset && w.endOffset === endOffset && other.kind === 'comment';
      });
      if (
        entries.some(
          (other) =>
            !attached.includes(other) &&
            other.word!.offset < endOffset &&
            other.word!.endOffset > offset,
        )
      )
        continue;
      let start = offset;
      for (const ref of line.refs) if (ref <= start) start++;
      if (p.text.slice(start, start + e.quote.length) !== e.quote) continue;
      if (!ranges.some((r) => r.offset === start))
        ranges.push({
          offset: start,
          length: e.quote.length,
          ids: attached.map((item) => item.id.slice(2)),
        });
    }
    if (ranges.length) p.commentRanges = ranges;
  }
}

function sameNote(a: FeedbackEntry, b: FeedbackEntry) {
  return (
    a.kind === b.kind &&
    a.author === b.author &&
    a.body === b.body &&
    a.parentId === b.parentId &&
    a.resolved === b.resolved &&
    a.date === b.date
  );
}

export function verifyReview(
  before: DocumentFeedback,
  after: DocumentFeedback,
  edited: Map<string, string>,
) {
  if (before.partial || after.partial) throw unsafe();
  const current = new Map(after.entries.map((e) => [e.id, e]));
  for (const item of before.entries) {
    if (item.kind !== 'comment' && !isRevision(item.kind)) continue;
    const found = current.get(item.id);
    if (
      !found ||
      !sameNote(item, found) ||
      found.quote !== (edited.get(item.id) ?? item.quote) ||
      found.word?.part !== item.word?.part ||
      found.word?.paragraph !== item.word?.paragraph ||
      found.word?.endParagraph !== item.word?.endParagraph
    )
      throw unsafe();
    if (edited.has(item.id) && found.word?.offset !== item.word?.offset) throw unsafe();
  }
}

// When the editor enumerates a table separately, manually setting a range
// in the body after it can shift both ends. Keep the source start, and move
// only the original end marker to its own reference if the new text, original
// range and both references prove this is the requested replacement.
export function reattachEdits(
  bytes: Uint8Array,
  original: WordReview,
  ids: Set<string>,
  edited: Map<string, string>,
) {
  if (!ids.size) return bytes;
  const archive = unzipSync(bytes);
  const next = inspectWord(new Map(Object.entries(archive)), true);
  const oldEntries = new Map(original.feedback.entries.map((e) => [e.id, e]));
  const newEntries = new Map(next.feedback.entries.map((e) => [e.id, e]));
  const moved = new Set<string>();
  for (const id of ids) {
    const key = 'c-' + id,
      before = oldEntries.get(key),
      after = newEntries.get(key);
    const w = before?.word,
      v = after?.word;
    const old = original.markers.get(id)?.point,
      ref = next.markers.get(id)?.point;
    if (
      !before ||
      !after ||
      !w ||
      !v ||
      !old ||
      !ref ||
      !sameNote(before, after) ||
      w.part !== body ||
      v.part !== body ||
      w.paragraph !== v.paragraph ||
      w.offset !== v.offset ||
      w.endParagraph !== w.paragraph ||
      v.endParagraph !== v.paragraph ||
      old.part !== body ||
      old.paragraph !== w.paragraph ||
      old.offset !== w.endOffset ||
      ref.part !== body ||
      ref.paragraph !== v.paragraph ||
      ref.offset < v.endOffset ||
      next.stories.get(body)?.[v.paragraph - 1]?.text.slice(v.offset, ref.offset) !==
        edited.get(key)
    )
      throw unsafe();
    if (ref.offset > v.endOffset) moved.add(id);
  }
  if (!moved.size) return bytes;
  archive[body] = moveEndsToReferences(archive[body], moved);
  // Callers always reload this package and verify all stories and reviews.
  return zipSync(archive, { level: 1 });
}

/** Free typing in Word can leave the end of a comment before the new run.
 * Only restore it if the original outside text and the existing reference
 * jointly prove the new boundaries. Fail closed on a lost, ambiguous range. */
export function protectManualComments(previous: Uint8Array, bytes: Uint8Array) {
  const old = reviewParts(previous);
  const comments = old.feedback.entries.filter((e) => e.kind === 'comment');
  if (!comments.length && !old.feedback.partial) return bytes;
  const next = reviewParts(bytes);
  if (old.feedback.partial || next.feedback.partial) throw unsafe();
  const byId = new Map(next.feedback.entries.map((e) => [e.id, e]));
  const repair = new Map<string, string>();
  for (const entry of comments) {
    const found = byId.get(entry.id);
    if (
      !found ||
      found.parentId !== entry.parentId ||
      found.author !== entry.author ||
      (entry.body && !found.body) ||
      (entry.word && !found.word && !entry.parentId)
    )
      throw unsafe();
    if (entry.parentId || !entry.quote || found.quote === entry.quote) continue;
    const w = entry.word!,
      v = found.word;
    const oldRef = old.markers.get(entry.id.slice(2))?.point;
    const ref = next.markers.get(entry.id.slice(2))?.point;
    if (
      v &&
      ref &&
      oldRef &&
      w.part === body &&
      v.part === body &&
      ref.part === body &&
      w.paragraph === w.endParagraph &&
      w.paragraph === oldRef.paragraph &&
      v.paragraph === v.endParagraph &&
      v.paragraph === ref.paragraph &&
      oldRef.offset === w.endOffset &&
      ref.offset > v.endOffset &&
      (!found.quote || entry.quote.startsWith(found.quote))
    ) {
      const before = old.stories.get(body)![w.paragraph - 1],
        after = next.stories.get(body)![v.paragraph - 1];
      if (
        !before.revised &&
        !after.revised &&
        before.text.slice(0, w.offset) === after.text.slice(0, v.offset) &&
        before.text.slice(w.endOffset) === after.text.slice(ref.offset)
      ) {
        const expected = after.text.slice(v.offset, ref.offset);
        for (const candidate of next.feedback.entries) {
          const id = candidate.id.slice(2),
            point = next.markers.get(id)?.point;
          if (
            (candidate === found || candidate.parentId === found.id) &&
            candidate.word?.paragraph === v.paragraph &&
            candidate.word.offset === v.offset &&
            candidate.word.endOffset === v.endOffset &&
            point?.offset === ref.offset
          )
            repair.set(id, expected);
        }
        continue;
      }
      throw unsafe();
    }
    if (!found.quote) throw unsafe();
  }
  if (!repair.size) return bytes;
  const archive = unzipSync(bytes);
  archive[body] = moveEndsToReferences(archive[body], new Set(repair.keys()));
  const checked = inspectWord(new Map(Object.entries(archive)), true);
  const reopened = new Map(checked.feedback.entries.map((e) => [e.id, e]));
  for (const [id, text] of repair) if (reopened.get('c-' + id)?.quote !== text) throw unsafe();
  return zipSync(archive);
}
