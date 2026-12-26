/** Source markup. Neither a reviewer's identity nor the intent of a mark is authenticated. */
export type FeedbackKind =
  | 'comment'
  | 'insertion'
  | 'deletion'
  | 'moveFrom'
  | 'moveTo'
  | 'format'
  | 'highlight'
  | 'underline'
  | 'strikeOut'
  | 'squiggly'
  | 'freeText'
  | 'caret'
  | 'stamp'
  | 'ink'
  | 'shape';

export type WordAnchor = {
  part: string;
  /** One-based XML paragraph numbers, in document order. Offsets refer to accepted text. */
  paragraph: number;
  offset: number;
  endParagraph: number;
  endOffset: number;
};
export type PageRegion = {
  /** Page in reader order, one-based. Bounds in the rotated page, from the top left. */
  page: number;
  bounds?: [number, number, number, number];
};
export interface FeedbackEntry {
  id: string;
  kind: FeedbackKind;
  author?: string;
  date?: string;
  /** Verbatim annotation text, separate from the selected passage or revision text. */
  body?: string;
  quote?: string;
  /** Only orientation for a point attachment. Never a quoted selection. */
  nearby?: string;
  word?: WordAnchor;
  pdf?: PageRegion;
  parentId?: string;
  resolved?: boolean;
  state?: string;
  visual?: boolean;
  clipped?: boolean;
}
export interface DocumentFeedback {
  format: 'docx' | 'pdf';
  entries: FeedbackEntry[];
  partial?: boolean;
  pages?: number;
  /** Pages with no extractable text may need visual inspection. */
  imagePages?: number[];
  failedPages?: number[];
  hidden?: number;
}

export const feedbackFile = /\.(docx|pdf)$/i;
export const isRevision = (kind: FeedbackKind) =>
  ['insertion', 'deletion', 'moveFrom', 'moveTo', 'format'].includes(kind);

export function feedbackLocation(entry: FeedbackEntry) {
  if (entry.pdf) return 'p. ' + entry.pdf.page;
  const w = entry.word;
  if (!w) return '';
  return (
    (w.part === 'word/document.xml' ? '' : w.part.replace(/^word\/|\.xml$/g, '') + ' · ') +
    '¶ ' +
    w.paragraph +
    (w.paragraph !== w.endParagraph ? '–' + w.endParagraph : '')
  );
}

export type FeedbackThread = { entry: FeedbackEntry; replies: FeedbackEntry[] };
/** Reply chains can be out of order or malformed. Do not drop orphan or cyclic replies. */
export function feedbackThreads(entries: FeedbackEntry[]) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const roots = new Map<string, FeedbackThread>();
  for (const e of entries) {
    let head = e;
    const seen = new Set<string>();
    while (head.parentId && byId.has(head.parentId) && seen.size < 64 && !seen.has(head.id)) {
      seen.add(head.id);
      head = byId.get(head.parentId)!;
    }
    if (head.parentId && byId.has(head.parentId)) head = e;
    const thread = roots.get(head.id) ?? { entry: head, replies: [] };
    if (e !== head) thread.replies.push(e);
    roots.set(head.id, thread);
  }
  return [...roots.values()];
}
