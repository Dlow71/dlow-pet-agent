import { documentQuery } from './document-page';
import {
  feedbackThreads,
  isRevision,
  type DocumentFeedback,
  type FeedbackEntry,
} from '../../contracts/src/feedback';

export function cleanText(value: unknown) {
  return typeof value === 'string'
    ? value.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    : '';
}

/** Bound both count and expanded text. A partial index is never presented as exhaustive. */
export class FeedbackIndex {
  private remaining = 2_000_000;
  private ids = new Set<string>();
  constructor(readonly data: DocumentFeedback) {}
  get full() {
    return this.data.entries.length >= 2000 || this.remaining <= 0;
  }
  add(entry: FeedbackEntry) {
    if (this.full || this.ids.has(entry.id)) {
      this.data.partial = true;
      return;
    }
    this.ids.add(entry.id);
    for (const key of ['body', 'quote', 'nearby', 'author', 'date', 'state'] as const) {
      const value = cleanText(entry[key]);
      const max = key === 'body' || key === 'quote' ? 4000 : key === 'nearby' ? 500 : 160;
      if (!value.trim()) delete entry[key];
      else {
        if (value.length > max) entry.clipped = this.data.partial = true;
        entry[key] = value.slice(0, max);
        this.remaining -= entry[key].length;
      }
    }
    this.data.entries.push(entry);
  }
}

/** Keep receipts small. Pagination is independent of body-text pagination. */
export function feedbackPage(
  report: DocumentFeedback,
  cursor = 0,
  preview = false,
  query?: string,
) {
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('Invalid feedback cursor');
  const { entries: all, ...metadata } = report;
  const needle = documentQuery(query);
  // Include the thread around a matching reply. A reply must not be mistaken for
  // a new assignment or stripped of its author's original request.
  const threads = feedbackThreads(all);
  const selected = needle
    ? threads.filter(({ entry, replies }) => {
        const thread = [entry, ...replies];
        return thread.some((e) =>
          [
            e.body,
            e.author,
            e.quote,
            e.kind,
            e.state,
            ...(e.resolved ? ['resolved', '已解决'] : []),
            ...(e.parentId ? ['reply', '回复'] : []),
          ].some((v) => v?.toLowerCase().includes(needle)),
        );
      })
    : threads;
  const entries = needle ? selected.flatMap(({ entry, replies }) => [entry, ...replies]) : all;
  const items: FeedbackEntry[] = [];
  let size = 0;
  for (const raw of entries.slice(cursor)) {
    let item = raw;
    const limit = preview ? 420 : 3200;
    // Escape-heavy inputs can occupy much more space than their character count.
    while (JSON.stringify(item).length > (preview ? 2100 : 11000)) {
      const cap = Math.min(
        limit,
        Math.floor(Math.max(item.body?.length ?? 0, item.quote?.length ?? 0) / 2),
      );
      if (cap < 1) break;
      item = {
        ...item,
        body: item.body?.slice(0, cap),
        quote: item.quote?.slice(0, cap),
        clipped: true,
      };
    }
    const length = JSON.stringify(item).length;
    if (
      items.length &&
      (size + length > (preview ? 2400 : 11500) || items.length >= (preview ? 4 : 40))
    )
      break;
    items.push(item);
    size += length;
  }
  return {
    ...metadata,
    ...(needle ? { query, sourceEntries: all.length } : {}),
    total: entries.length,
    threadCount: selected.length,
    replyCount: entries.length - selected.length,
    resolvedCount: selected.filter(({ entry }) => entry.resolved).length,
    revisionCount: selected.filter(({ entry }) => isRevision(entry.kind)).length,
    items,
    nextCursor: cursor + items.length < entries.length ? cursor + items.length : null,
  };
}

// Body searches and later pages should not repeat unrelated comments.
export function feedbackPreview(report: DocumentFeedback, include: boolean) {
  if (include) return feedbackPage(report, 0, true);
  const { entries, ...metadata } = report;
  return { ...metadata, total: entries.length, items: [], nextCursor: entries.length ? 0 : null };
}
