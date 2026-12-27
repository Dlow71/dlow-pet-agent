import type { FeedbackEntry } from './feedback';

export type WordReply = { commentId: string; text: string };
export type ReplyRequest = { reviewId: string; items: WordReply[] };
export const replyLength = 1600;
export const replyNameLength = 40;
export const replyCount = 20;

export function replyTarget(entry: FeedbackEntry) {
  return (
    entry.kind === 'comment' &&
    !entry.parentId &&
    !entry.resolved &&
    !entry.clipped &&
    entry.word?.part === 'word/document.xml' &&
    /^c-(?:0|[1-9]\d{0,9})$/.test(entry.id)
  );
}

export function replyText(value: unknown, name = false) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (
    !text ||
    text.length > (name ? replyNameLength : replyLength) ||
    (name && text.includes('\n')) ||
    /[\x00-\x09\x0b-\x1f\ufffc\ufffe\uffff\p{Cs}]/u.test(text)
  )
    return '';
  return text;
}
