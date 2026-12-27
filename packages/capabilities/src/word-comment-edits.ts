import { replyTarget } from '../../contracts/src/word-replies';
import type { TextReplacement } from './office';
import type { inspectWord } from './word-feedback';

type Review = ReturnType<typeof inspectWord>;
const body = 'word/document.xml';
const refuse = () =>
  new Error(
    'Choose one exact phrase inside an open Word comment on a single body paragraph. Read the comments again.',
  );

/** Resolve only against the given marks, never fall back to a document-wide
 * search. XML offsets and the positions in accepted text need not agree. */
export function planCommentEdits(review: Review, items: TextReplacement[]) {
  const entries = new Map(review.feedback.entries.map((entry) => [entry.id, entry]));
  const comments = new Map<string, string>();
  const expected = new Map<number, string>();
  const lines = review.stories.get(body);
  if (!lines || review.feedback.partial) throw refuse();
  const ordered = items
    .map((item) => {
      const { commentId, find, replace } = item;
      if (
        !commentId ||
        comments.has(commentId) ||
        item.part !== undefined ||
        item.paragraph !== undefined ||
        item.offset !== undefined ||
        item.all ||
        typeof find !== 'string' ||
        !find.trim() ||
        find.length > 2000 ||
        typeof replace !== 'string' ||
        replace === find ||
        replace.length > 4000 ||
        /[\x00-\x1f\ufffc\ufffe\uffff\p{Cs}]/u.test(replace)
      )
        throw refuse();
      const entry = entries.get(commentId);
      if (!entry || !replyTarget(entry) || !entry.word || !entry.quote) throw refuse();
      const { paragraph, endParagraph, offset } = entry.word;
      const index = paragraph - 1;
      const line = lines[index];
      const mark = review.markers.get(commentId.slice(2));
      if (
        paragraph !== endParagraph ||
        !line ||
        line.contents ||
        mark?.textStart === undefined ||
        mark.textEnd === undefined ||
        mark.textEnd - mark.textStart !== entry.quote.length ||
        !line.text.startsWith(entry.quote, offset)
      )
        throw refuse();
      const start = entry.quote.indexOf(find);
      if (start === -1 || entry.quote.indexOf(find, start + 1) !== -1) throw refuse();
      const next = entry.quote.slice(0, start) + replace + entry.quote.slice(start + find.length);
      if (!next.trim() || next.length > 4000) throw refuse();
      comments.set(commentId, next);
      return {
        paragraph: index,
        at: offset + start,
        offset: mark.textStart + start,
        find,
        replace,
      };
    })
    .sort((a, b) => b.paragraph - a.paragraph || b.at - a.at);
  // Work backwards within each paragraph so a change in length never moves
  // an unprocessed target. Treat the batch as a single, verifiable copy.
  const replacements = ordered.map(({ at, ...r }, i) => {
    const previous = ordered[i - 1];
    if (previous?.paragraph === r.paragraph && at + r.find.length > previous.at) throw refuse();
    const old = expected.get(r.paragraph) ?? lines[r.paragraph].text;
    expected.set(r.paragraph, old.slice(0, at) + r.replace + old.slice(at + r.find.length));
    return { ...r, part: body };
  });
  return {
    replacements,
    verify(after: Review) {
      const result = after.stories.get(body);
      const changed = new Map(after.feedback.entries.map((entry) => [entry.id, entry]));
      if (
        !result ||
        result.length !== lines.length ||
        after.feedback.partial ||
        lines.some((line, i) => result[i].text !== (expected.get(i) ?? line.text))
      )
        throw refuse();
      for (const e of entries.values()) {
        if (e.kind !== 'comment' || e.parentId) continue;
        const current = changed.get(e.id);
        // A second instructor may have marked the same words independently.
        // Refuse a copy that would also change a different thread's quote.
        if (
          !current ||
          current.quote !== (comments.get(e.id) ?? e.quote) ||
          current.word?.paragraph !== e.word?.paragraph ||
          current.word?.part !== e.word?.part
        )
          throw refuse();
      }
    },
  };
}
