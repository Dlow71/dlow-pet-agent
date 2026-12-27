import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, LocateFixed } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  feedbackThreads,
  feedbackLocation,
  type DocumentFeedback,
  type FeedbackEntry,
} from '../../../../packages/contracts/src/feedback';
import {
  replyCount,
  replyLength,
  replyNameLength,
  replyTarget,
  replyText,
  type WordReply,
} from '../../../../packages/contracts/src/word-replies';

export type DraftReplies = {
  id: string;
  pending: boolean;
  layout?: boolean;
};

type Props = {
  file: DocumentFeedback;
  draft: DraftReplies;
  update: (next: DraftReplies) => void;
  locate: (target: FeedbackEntry) => void;
  finish: (items: WordReply[], author: string) => void;
  back: () => void;
  hasSelection: boolean;
  visible: boolean;
  context?: () => void;
};

export function ReplyPane({
  file,
  draft,
  update,
  locate,
  finish,
  back,
  hasSelection,
  visible,
  context,
}: Props) {
  const { t } = useTranslation();
  const threads = useMemo(
    () => feedbackThreads(file.entries).filter((row) => replyTarget(row.entry)),
    [file],
  );
  const field = useRef<HTMLTextAreaElement>(null);
  const [discard, askDiscard] = useState(false);
  const [thread, readThread] = useState(false);
  const { id } = draft;
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [author, setAuthor] = useState(() => t('Author'));
  const index = threads.findIndex((row) => row.entry.id === id);
  const { entry, replies } = threads[index];
  const value = texts[id] ?? '';
  const targets = Object.keys(texts).filter((k) => texts[k]?.trim());
  const invalid = targets.filter((k) => !replyText(texts[k]));
  const name = replyText(author, true);
  const existing = useMemo(
    () => new Map(threads.map((row) => [row.entry.id, row.replies])),
    [threads],
  );
  const duplicates = targets.filter((k) =>
    existing.get(k)?.some((old) => old.author === name && old.body === replyText(texts[k])),
  );
  const issues = new Set([...invalid, ...duplicates]);
  // Long theses may have hundreds of threads. Do not regenerate the menu
  // or invalidate the document canvas for each character typed.
  const menuState = JSON.stringify([targets, [...issues]]);
  const options = useMemo(() => {
    const [saved, invalid] = (JSON.parse(menuState) as string[][]).map((keys) => new Set(keys));
    return threads.map(({ entry: e }) => (
      <option key={e.id} value={e.id}>
        {invalid.has(e.id) ? '! ' : saved.has(e.id) ? '✓ ' : ''}
        {feedbackLocation(e) +
          ' · ' +
          (e.body || e.quote || e.author || t('Comment')).replace(/\s+/gu, ' ').slice(0, 80)}
      </option>
    ));
  }, [threads, t, menuState]);
  const count = targets.length;
  const full = count >= replyCount && !value.trim();
  const valid = !!name && !!count && count <= replyCount && !issues.size;
  const jump = (next: string) => {
    askDiscard(false);
    readThread(false);
    update({ ...draft, id: next, layout: false });
  };
  const submit = () => {
    if (valid)
      finish(
        targets.map((commentId) => ({ commentId, text: replyText(texts[commentId]) })),
        name,
      );
  };
  useLayoutEffect(() => {
    if (visible) field.current?.focus({ preventScroll: true });
  }, [id, visible, draft.layout]);
  return (
    <div className="os-pane os-reply-pane">
      <div className="os-heading">
        {t('Reply to Word comments')}
        {context && (
          <button className="os-link" onClick={context}>
            {t('Show passage')}
          </button>
        )}
        <small>
          {index + 1} / {threads.length}
        </small>
      </div>
      {threads.length > 1 && (
        <div className="os-line os-thread-nav">
          <button
            aria-label={t('Previous comment')}
            title={t('Previous comment')}
            disabled={!index}
            onClick={() => jump(threads[index - 1].entry.id)}
          >
            <ChevronLeft size={15} />
          </button>
          <select aria-label={t('Open comment')} value={id} onChange={(e) => jump(e.target.value)}>
            {options}
          </select>
          <button
            aria-label={t('Next comment')}
            title={t('Next comment')}
            disabled={index >= threads.length - 1}
            onClick={() => jump(threads[index + 1].entry.id)}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      )}
      <div className="os-block os-mark" key={id}>
        <div className="os-line">
          <strong title={entry.author}>{entry.author || t('Comment')}</strong>
          <button className="os-link" onClick={() => locate(entry)}>
            <LocateFixed size={13} />
            {feedbackLocation(entry)}
          </button>
          {!!replies.length && (
            <button
              type="button"
              className="os-link os-toggle-thread"
              aria-expanded={thread}
              onClick={() => readThread(!thread)}
            >
              {thread ? t('Back to comment') : t('Show replies') + ' · ' + replies.length}
            </button>
          )}
        </div>
        {thread ? (
          <div className="os-replies" tabIndex={0} key="thread">
            {replies.map((r) => (
              <div key={r.id}>
                <small>{r.author}</small>
                <p>{r.body || t('Check the original mark visually.')}</p>
              </div>
            ))}
          </div>
        ) : (
          <div className="os-comment-body" tabIndex={0} key="comment">
            <p>{entry.body || t('Check the original mark visually.')}</p>
            {entry.quote && <p className="os-mark-quote">{entry.quote}</p>}
          </div>
        )}
      </div>
      <label className="os-reply-text">
        <span className="os-line">
          {t('Your reply')}
          <small>
            {value.length} / {replyLength}
          </small>
        </span>
        <textarea
          ref={field}
          key={id}
          aria-label={t('Your reply')}
          rows={4}
          autoComplete="off"
          aria-invalid={issues.has(id)}
          readOnly={full}
          value={value}
          placeholder={t('What changed and where? If you kept the text, explain why.')}
          onChange={(e) => {
            askDiscard(false);
            const next = { ...texts, [id]: e.target.value };
            const pending = Object.values(next).some((value) => !!value.trim());
            setTexts(next);
            if (pending !== draft.pending) update({ ...draft, pending });
          }}
        />
      </label>
      {(full || count > replyCount) && (
        <small className="os-warning">{t('Write up to 20 replies at a time.')}</small>
      )}
      <label className="os-reply-name">
        <span>{t('Name shown on all replies')}</span>
        <input
          autoComplete="off"
          aria-invalid={!name}
          value={author}
          onChange={(e) => {
            askDiscard(false);
            setAuthor(e.target.value);
          }}
        />
      </label>
      {!name && (
        <small className="os-warning">
          {t('Enter a name of up to {{limit}} characters.', { limit: replyNameLength })}
        </small>
      )}
      {!!issues.size && (
        <div className="os-line">
          <small className="os-warning" role="alert">
            {t(
              duplicates.length
                ? 'This reply is already in the thread.'
                : 'Shorten the reply or remove unsupported characters.',
            )}
          </small>
          {!issues.has(id) && (
            <button onClick={() => jump([...issues][0])}>{t('Check reply')}</button>
          )}
        </div>
      )}
      {count > 1 && (
        <details className="os-reply-summary">
          <summary>
            {t('Check all replies')} · {count}
          </summary>
          {targets.map((key) => (
            <button key={key} onClick={() => jump(key)}>
              <strong>
                {feedbackLocation(threads.find((row) => row.entry.id === key)!.entry)}
              </strong>
              {texts[key]}
            </button>
          ))}
        </details>
      )}
      <small>
        {t('Replies include the name and time. Nothing is sent and no comment is marked resolved.')}
      </small>
      {hasSelection && <small>{t('Writing replies clears the current review selection.')}</small>}
      <div className="os-line os-bottom">
        {discard ? (
          <>
            <button onClick={() => askDiscard(false)}>{t('Keep writing')}</button>
            <button className="os-link" onClick={back}>
              {t('Discard replies')} · {count}
            </button>
          </>
        ) : (
          <>
            <button onClick={() => (count ? askDiscard(true) : back)}>
              {t(count ? 'Cancel replies' : 'Back to comments')}
            </button>
            <button className="os-primary" onClick={submit} disabled={!valid}>
              {t('Add to working copy')}
              {!!count && ' · ' + count}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
