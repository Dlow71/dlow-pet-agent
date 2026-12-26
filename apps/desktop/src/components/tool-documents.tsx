import './tool-documents.css';
import { ArrowUpRight, MessageSquareText, FileCheck2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { ChatMessage } from '@dlow-pet/contracts';
import { feedbackLocation, type FeedbackEntry } from '../../../../packages/contracts/src/feedback';
import type { OfficeLink } from '../../../../packages/contracts/src/office';
import { feedbackKind, feedbackStatus } from '../office/feedback';

export type OpenDocument = (link: OfficeLink, attach?: boolean, layoutOnly?: boolean) => void;
type Recorded = {
  checks?: import('../../../../packages/capabilities/src/word-checks').SubmissionSummary;
  feedback?: { total?: number; items?: FeedbackEntry[]; partial?: boolean };
  items?: FeedbackEntry[];
  total?: number;
  totalBlocks?: number;
  sourceEntries?: number;
  sourceBlocks?: number;
  changes?: number;
  recalculated?: number;
  chartUpdates?: number;
  chartReview?: boolean;
  replyCount?: number;
  revisionCount?: number;
  resolvedCount?: number;
  outline?: boolean;
  partial?: boolean;
};

export function toolDocument(message: ChatMessage, t: TFunction) {
  const tool = message.tool;
  const link = tool?.document;
  if (!link || tool.status !== 'completed' || tool.category !== 'office') return;
  // Old and compacted transcripts may have lost the full receipt. The action
  // always uses the source recorded by the runtime, never a path in the text.
  let result: Recorded = {};
  if (message.text.length <= 32000) {
    try {
      result = JSON.parse(message.text) ?? {};
    } catch {
      /* Keep the file link. */
    }
  }
  const feedback = tool.name === 'read_feedback';
  const checks =
    tool.name === 'read_file' &&
    /\.docx$/i.test(link.name) &&
    typeof result.checks?.review?.comments === 'number' &&
    typeof result.checks?.review?.revisions === 'number'
      ? result.checks
      : undefined;
  const total = feedback ? result.total : result.totalBlocks;
  const source = feedback ? result.sourceEntries : result.sourceBlocks;
  const summary = checks
    ? t('Before submission')
    : typeof result.changes === 'number'
      ? t('Saved a copy with {{count}} edits', { count: result.changes })
      : result.outline && typeof total === 'number'
        ? t('Outline entries · {{count}}', { count: total })
        : typeof total === 'number'
          ? typeof source === 'number'
            ? t('{{found}} of {{total}} returned', { found: total, total: source })
            : feedback
              ? t('Review items found · {{count}}', { count: total })
              : t('Text blocks found · {{count}}', { count: total })
          : link.name;
  const items = feedback ? result.items : result.feedback?.items;
  const marks = Array.isArray(items)
    ? items.filter((e) => e && typeof e.id === 'string' && typeof e.kind === 'string')
    : [];
  const details = [
    checks && t('Comments incl. replies') + ' ' + checks.review.comments,
    checks && t('Revisions') + ' ' + checks.review.revisions,
    checks?.fieldChecks?.missingBookmarks &&
      t('Missing bookmark targets') + ' ' + checks.fieldChecks.missingBookmarks,
    checks?.fieldChecks?.errorText &&
      t('Possible field errors') + ' ' + checks.fieldChecks.errorText,
    checks?.metadata && Object.values(checks.metadata).some(Boolean) && t('Check identity details'),
    result.replyCount && t('Replies · {{count}}', { count: result.replyCount }),
    result.revisionCount && t('Tracked changes · {{count}}', { count: result.revisionCount }),
    result.resolvedCount && t('Resolved in file · {{count}}', { count: result.resolvedCount }),
    result.recalculated && t('Recalculated formulas · {{count}}', { count: result.recalculated }),
    result.chartUpdates && t('Chart points refreshed · {{count}}', { count: result.chartUpdates }),
  ]
    .filter(Boolean)
    .join('　');
  return {
    link: { ...link, feedback, submission: !!checks || link.submission },
    summary,
    details,
    marks,
    partial: result.partial || result.feedback?.partial || checks?.partial,
    chartReview: result.chartReview,
  };
}

export function ReviewShortcut({
  messages,
  open,
}: {
  messages: ChatMessage[];
  open: OpenDocument;
}) {
  const { t } = useTranslation();
  let source: OfficeLink | undefined;
  for (const { tool } of messages) {
    if (
      (tool?.name !== 'read_feedback' &&
        !(tool?.name === 'read_file' && tool.document?.submission)) ||
      tool.category !== 'office' ||
      tool.status !== 'completed' ||
      !tool.document
    )
      continue;
    if (source && JSON.stringify(source.source) !== JSON.stringify(tool.document.source))
      return <span className="tool-group-status">{t('Review sources')}</span>;
    if (!source || tool.name === 'read_feedback' || source.submission) source = tool.document;
  }
  if (!source) return null;
  const link = source;
  return (
    <button
      className="tool-review-shortcut"
      type="button"
      title={link.name}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        open(link.submission ? link : { ...link, feedback: true });
      }}
    >
      {link.submission ? <FileCheck2 size={13} /> : <MessageSquareText size={13} />}
      {t(link.submission ? 'Open checks' : 'Open feedback')}
      <ArrowUpRight size={12} />
    </button>
  );
}

export function ToolDocument({
  record,
  output,
  open,
}: {
  record: NonNullable<ReturnType<typeof toolDocument>>;
  output: string;
  open: OpenDocument;
}) {
  const { t } = useTranslation();
  const { link, summary, marks, partial } = record;
  return (
    <div className="tool-document">
      <button
        type="button"
        className="tool-document-open"
        onClick={() => open(link)}
        title={link.name}
      >
        <bdi>{link.name}</bdi>
        <span>
          {link.submission
            ? t('Open checks')
            : link.feedback
              ? t('Open feedback')
              : t('Open document')}
        </span>
        <ArrowUpRight size={14} />
      </button>
      <p>
        {summary}
        {partial ? ' · ' + t('Partial results') : ''}
      </p>
      {record.details && <p>{record.details}</p>}
      {record.chartReview && (
        <p className="tool-document-warning">
          {t('Check chart data. Some chart values could not be verified.')}
        </p>
      )}
      {marks.length > 0 && (
        <div className="tool-document-marks">
          {marks.map((entry, i) => {
            const content = entry.body || entry.quote || t('Check the mark on the original page');
            return (
              <button
                type="button"
                key={entry.id + '-' + i}
                onClick={() => open({ ...link, feedback: true, feedbackId: entry.id })}
                title={t('Find this mark in the document')}
              >
                <span>
                  {[
                    feedbackLocation(entry),
                    entry.author,
                    entry.parentId ? t('Reply') : feedbackKind(entry, t),
                    feedbackStatus(entry, t),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <bdi>{content}</bdi>
              </button>
            );
          })}
        </div>
      )}
      <details>
        <summary>{t('Raw output')}</summary>
        <pre>{output}</pre>
      </details>
    </div>
  );
}
