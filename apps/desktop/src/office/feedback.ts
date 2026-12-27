import {
  feedbackLocation,
  feedbackThreads,
  type DocumentFeedback,
  isRevision,
  type FeedbackEntry,
  type FeedbackKind,
  type FeedbackThread,
} from '../../../../packages/contracts/src/feedback';
import { wordParagraph, select, type Piece, type Slice } from './document';

const names: Record<FeedbackKind, string> = {
  comment: 'Comment',
  insertion: 'Inserted text',
  deletion: 'Deleted text',
  moveFrom: 'Moved from',
  moveTo: 'Moved to',
  format: 'Formatting change',
  highlight: 'Highlight',
  underline: 'Underline',
  strikeOut: 'Strikeout',
  squiggly: 'Wavy underline',
  freeText: 'Text box',
  caret: 'Insertion mark',
  stamp: 'Stamp',
  ink: 'Handwriting',
  shape: 'Drawing',
};
type Translator = (key: string) => string;
export const feedbackKind = (e: FeedbackEntry, t: Translator) => t(names[e.kind]);

export function feedbackStatus(entry: FeedbackEntry, t: Translator) {
  if (entry.resolved) return t('Resolved in file');
  if (!entry.state) return '';
  const states: Record<string, string> = {
    Accepted: 'Accepted in file',
    Rejected: 'Rejected in file',
    Cancelled: 'Cancelled in file',
    Completed: 'Completed in file',
    None: 'No review status',
  };
  return Object.hasOwn(states, entry.state) ? t(states[entry.state]) : entry.state;
}

// The PDF font mapping sometimes emits CJK compatibility radicals. Limit
// normalization to one-to-one CJK folds: never conflate digits, units or symbols.
const fold = (s: string) =>
  s.replace(/[\u2e80-\u2fdf\uf900-\ufaff]/gu, (c) => {
    const mapped = c.normalize('NFKC');
    return mapped.length === 1 ? mapped : c;
  });
type Match = { piece?: Piece; selection?: Slice };

/** One explicit, pending range per paragraph. Other notes remain available
 * for the next pass, even if they mark the same words. */
export function pendingMatches(
  cards: (FeedbackThread & Match)[],
  handled: (entry: FeedbackEntry) => boolean,
) {
  const seen = new Set<string>();
  return cards.flatMap(({ entry, replies, selection }) => {
    if (
      !selection?.editable ||
      entry.resolved ||
      isRevision(entry.kind) ||
      handled(entry) ||
      seen.has(selection.key)
    )
      return [];
    seen.add(selection.key);
    return [{ entry, replies, selection }];
  });
}
// A thesis can contain thousands of paragraphs. Fold it once per draft and
// cache each visible result while a reader searches, filters or ticks a box.
export function createFeedbackMatcher(pieces: Piece[], external: boolean) {
  const cache = new WeakMap<FeedbackEntry, Match>();
  let lines: string[] | undefined;
  const getLines = () => (lines ??= pieces.map((p) => (p.at.kind === 'docx' ? fold(p.text) : '')));
  return (e: FeedbackEntry): Match => {
    const cached = cache.get(e);
    if (cached) return cached;
    const result = findMatch(pieces, e, external, getLines);
    if (e.resolved) delete result.selection;
    cache.set(e, result);
    return result;
  };
}
export function matchFeedback(pieces: Piece[], e: FeedbackEntry, external: boolean) {
  return createFeedbackMatcher(pieces, external)(e);
}
function findMatch(
  pieces: Piece[],
  e: FeedbackEntry,
  external: boolean,
  getLines: () => string[],
): Match {
  const { word, quote } = e;
  if (!external) {
    if (!word || word.part !== 'word/document.xml') return {};
    const piece = wordParagraph(pieces, word.paragraph);
    if (!piece || piece.at.kind !== 'docx') return {};
    const exact = piece.commentRanges?.find((r) => r.ids.includes(e.id.slice(2)));
    if (
      e.kind === 'comment' &&
      exact &&
      !e.clipped &&
      quote &&
      piece.text.slice(exact.offset, exact.offset + exact.length) === quote
    )
      return { piece, selection: select(piece, exact.offset, exact.length) };
    if (
      e.kind === 'highlight' &&
      !e.clipped &&
      quote &&
      !piece.readOnly &&
      piece.text.slice(word.offset, word.endOffset) === quote
    )
      return { piece, selection: select(piece, word.offset, quote.length) };
    return { piece };
  }
  // External excerpts must be unique, contiguous and literal. No fuzzy edits.
  if (
    !quote ||
    e.clipped ||
    isRevision(e.kind) ||
    quote.trim().length < 4 ||
    /[\uFFFC\r\n]/.test(quote) ||
    (word && word.paragraph !== word.endParagraph)
  )
    return {};
  const query = fold(quote);
  let found: { piece: Piece; selection?: Slice } | undefined;
  const source = getLines();
  for (const [i, line] of source.entries()) {
    const piece = pieces[i];
    const offset = line.indexOf(query);
    if (offset < 0) continue;
    if (found || line.indexOf(query, offset + 1) !== -1) return {};
    const selection = select(piece, offset, quote.length);
    found = { piece, selection: selection.editable ? selection : undefined };
  }
  return found ?? {};
}

export async function feedbackFingerprint({ entry, replies }: FeedbackThread, base: string) {
  const identity = [entry, ...replies].map((e) => [
    e.id,
    e.kind,
    e.author,
    e.date,
    e.body,
    e.state,
    e.resolved,
    // A successful Word rewrite moves the quote but keeps the same review thread.
    e.word && e.kind === 'comment' && e.body
      ? e.date
        ? null
        : [e.word.part, e.word.paragraph]
      : e.quote,
    e.pdf ? base : null,
  ]);
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(identity)),
  );
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('');
}

// Preserve a manually checked item only for replies we just authored in
// this working copy. A new reply from a reviewer must still reopen it.
export async function progressAfterReplies(
  before: DocumentFeedback,
  after: DocumentFeedback,
  ids: string[],
  base: string,
) {
  const index = (file: DocumentFeedback) =>
    new Map(feedbackThreads(file.entries).map((row) => [row.entry.id, row]));
  const old = index(before),
    current = index(after);
  return Promise.all(
    ids.map(async (id) => {
      const from = old.get(id),
        to = current.get(id);
      if (!from || !to || to.replies.length !== from.replies.length + 1)
        throw new Error('Could not preserve review marks');
      return {
        from: await feedbackFingerprint(from, base),
        to: await feedbackFingerprint(to, base),
      };
    }),
  );
}

export function feedbackText(thread: FeedbackThread, t: Translator) {
  const e = thread.entry;
  const line = (key: string, value?: string) => (value ? t(key) + ' · ' + value : undefined);
  return [
    [feedbackKind(e, t), feedbackLocation(e), e.author, feedbackStatus(e, t)]
      .filter(Boolean)
      .join(' · '),
    line('Reviewer note', e.body),
    line(isRevision(e.kind) ? 'Revision text' : 'Marked text', e.quote),
    !e.quote && line('Nearby text', e.nearby),
    e.visual && t('Check the original mark visually.'),
    ...thread.replies.map((r) =>
      [t('Reply'), r.author, r.body, feedbackStatus(r, t)].filter(Boolean).join(' · '),
    ),
    (e.clipped || thread.replies.some((r) => r.clipped)) && t('Excerpt shortened'),
  ]
    .filter(Boolean)
    .join('\n');
}

export function feedbackSlice(
  thread: FeedbackThread,
  name: string,
  base: string,
  t: Translator,
): Slice {
  const text = feedbackText(thread, t);
  return {
    key: 'feedback-' + base + '-' + thread.entry.id,
    label: [t('Feedback'), name.slice(-170), feedbackLocation(thread.entry)]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 300),
    editable: false,
    feedback: true,
    feedbackId: thread.entry.id,
    external: base,
    offset: 0,
    text: text.length > 12000 ? text.slice(0, 11800) + '\n… ' + t('Excerpt shortened') : text,
  };
}
