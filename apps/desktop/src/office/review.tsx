import { useRef, useState, type ReactNode } from 'react';
import { ReviewSelections, canLocate, useSelectionPage } from './review-selections';
import { useTranslation } from 'react-i18next';
import {
  Check,
  FileDiff,
  BookOpen,
  ArrowDownToLine,
  PencilLine,
  Send,
  ScanText,
  LoaderCircle,
  Presentation,
  MessagesSquare,
} from 'lucide-react';
import type {
  OfficeAnswer,
  DeskFormat,
  OfficeChange,
} from '../../../../packages/contracts/src/office';
import { RevisionPair } from './revision-pair';
import { VoicePanel, voicePrompt } from './wording';
import { warnings, type Slice } from './document';

export type Proposal = {
  answer: OfficeAnswer;
  manual: boolean;
  selected: number[];
  previous?: Proposal;
  customized?: number[];
};
type Props = {
  choice?: ReactNode;
  format: DeskFormat;
  scope: Slice[];
  previews: OfficeChange[];
  proposal?: Proposal;
  model: string;
  connect?: () => void;
  vision?: boolean;
  configure?: () => void;
  pending: boolean;
  dirty: boolean;
  available: boolean;
  reviewOnly?: boolean;
  reading?: boolean;
  capture: (editable: boolean, asSlide?: boolean) => void;
  browse: () => void;
  remove: (i: number) => void;
  locate: (s: Slice) => void;
  setManual: (active: boolean) => void;
  sample: (id: number) => void;
  defense: () => void;
  takeToChat: (instruction: string) => void;
  ask: (text: string) => void;
  cancel: () => void;
  propose: (value?: Proposal) => void;
  apply: (tracked: boolean) => void;
};
const responseWithChanges =
  'Draft a point-by-point reply. Cite the selected version changes for each reviewer note. Separate changes visible in the working copy from plans and unresolved questions. If the excerpts do not show a fix, say so. Do not infer approval or submission.';
const summarizeChanges =
  'Summarize the selected differences with their locations. Distinguish text and formatting changes from displayed calculation results. Cite the excerpts and flag what still needs checking. Do not infer that the original was updated.';
const feedbackPrompts = [
  'Explain each reviewer comment, identify the evidence needed and give a prioritized checklist. Separate replies and previous changes. Flag marks with no text.',
  'Propose edits only to the editable excerpts in light of the reviewer feedback. Preserve evidence and citations. Explain anything that still needs confirmation.',
  'Draft a point-by-point response to the reviewer. Distinguish proposed actions from completed changes and flag missing evidence.',
];
const prompts = {
  pdf: [feedbackPrompts[0], feedbackPrompts[2]],
  docx: [
    'Polish academic language while preserving claims, data and citations.',
    'Check whether the evidence supports each conclusion. Flag missing evidence and causal overclaims.',
    'Align the abstract with the research question, method, results and limitations. Do not invent details.',
  ],
  xlsx: [
    'Check formulas, units, denominators and consistency with the reference cells.',
    'Explain the trend in the selected cells and identify outliers. Do not change any cells.',
  ],
  pptx: [
    'Shorten the slide text for a thesis defense. Keep all numbers, qualifications and sources.',
    'Check the claims against the supplied evidence. Suggest concise, accurate slide titles.',
  ],
};
const titles = {
  pdf: ['Revision checklist', 'Draft a response'],
  docx: ['Academic polish', 'Evidence check', 'Refine abstract'],
  xlsx: ['Check formulas', 'Explain trends'],
  pptx: ['Defense slides', 'Verify claims'],
};

function Sources({
  ids,
  scope,
  locate,
}: {
  ids: number[];
  scope: Slice[];
  locate: Props['locate'];
}) {
  return (
    <>
      {ids.map((i) => (
        <details key={i}>
          <summary>↳ {scope[i - 1].label}</summary>
          {canLocate(scope[i - 1]) ? (
            <button className="os-excerpt" onClick={() => locate(scope[i - 1])}>
              {scope[i - 1].text} {scope[i - 1].display}
            </button>
          ) : (
            <p className="os-excerpt">
              {scope[i - 1].text} {scope[i - 1].display}
            </p>
          )}
        </details>
      ))}
    </>
  );
}

export function Review({
  choice,
  connect,
  vision,
  configure,
  previews,
  setManual,
  format,
  scope,
  model,
  proposal,
  pending,
  dirty,
  available,
  reviewOnly,
  reading,
  propose,
  sample,
  defense,
  takeToChat,
  ask,
  cancel,
  apply,
  capture,
  browse,
  remove,
  locate,
}: Props) {
  const { t } = useTranslation();
  const [feedback, setFeedback] = useState('');
  const [rewrite, setRewrite] = useState<{ id: number; text: string }>();
  const [prompt, setPrompt] = useState<string>();
  const promptField = useRef<HTMLTextAreaElement>(null);
  const pagination = useSelectionPage(scope.length);
  const [editing, edit] = useState<{ index: number; value: string }>();
  const count = scope.filter((p) => p.editable && !p.styleOnly).length;
  const writing = format === 'docx' || format === 'pptx';
  const voice = scope.findIndex((p) => p.styleOnly) + 1;
  function natural() {
    setPrompt(t(voicePrompt));
    promptField.current?.focus({ preventScroll: true });
    promptField.current?.scrollIntoView({ block: 'center' });
  }
  const hasFeedback = scope.some((p) => p.feedback);
  const hasChanges = scope.some((p) => p.comparison);
  const images = scope.some((p) => p.image);
  const visionMissing = images && !vision;
  const instruction =
    prompt ??
    (images
      ? t(
          'Transcribe legible review marks in these crops. Flag uncertain characters. Separate the reviewer’s words from your proposed changes.',
        )
      : hasChanges && !count
        ? t(hasFeedback ? responseWithChanges : summarizeChanges)
        : hasFeedback
          ? t(feedbackPrompts[count ? 1 : 0])
          : '');
  if (choice) return choice;
  if (pending)
    return (
      <>
        <div className="os-heading" role="status">
          <LoaderCircle size={15} className="spin" />
          {t('Review in progress')} · {previews.length}
        </div>
        <p className="os-info">
          {t(
            'Suggestions appear as they arrive. The working copy stays unchanged until you apply them.',
          )}
        </p>
        {previews.map((c) => (
          <article key={c.id} className="os-block os-diff">
            <strong>{scope[c.id - 1].label}</strong>
            <RevisionPair before={c.before} after={c.after} />
            <p>{c.reason}</p>
          </article>
        ))}
        <div className="os-bottom">
          <button onClick={cancel}>{t('Stop')}</button>
        </div>
      </>
    );
  if (proposal) {
    const { answer, selected, manual } = proposal;
    return (
      <>
        <div className="os-heading">
          <FileDiff size={17} />
          {t(manual ? 'Manual revision' : 'Review suggestions')}
        </div>
        {!manual && (
          <div className="os-info">
            {answer.summary}
            <Sources ids={answer.sources} scope={scope} locate={locate} />
          </div>
        )}
        {answer.changes.map((c) => {
          const on = selected.includes(c.id);
          return (
            <article key={c.id} className="os-block os-diff" data-chosen={on}>
              <label>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() =>
                    propose({
                      ...proposal,
                      selected: on ? selected.filter((i) => i !== c.id) : [...selected, c.id],
                    })
                  }
                />
                {scope[c.id - 1].label}
              </label>
              <RevisionPair before={c.before} after={c.after} editing={rewrite?.id === c.id} />
              {rewrite?.id === c.id ? (
                <>
                  <textarea
                    autoFocus
                    rows={6}
                    aria-label={t('Edit suggestion')}
                    value={rewrite.text}
                    maxLength={12000}
                    onChange={(e) => setRewrite({ id: c.id, text: e.target.value })}
                  />
                  <div className="os-line">
                    <button onClick={() => setRewrite(undefined)}>{t('Cancel')}</button>
                    <button
                      className="os-primary"
                      disabled={
                        !rewrite.text.trim() ||
                        rewrite.text === c.before ||
                        /[\x00-\x1f]/.test(rewrite.text)
                      }
                      onClick={() => {
                        const changed = { ...c, after: rewrite.text };
                        propose({
                          ...proposal,
                          customized: [...new Set([...(proposal.customized ?? []), c.id])],
                          answer: {
                            ...answer,
                            changes: answer.changes.map((old) => (old.id === c.id ? changed : old)),
                          },
                          selected: warnings(format, c.before, changed.after).length
                            ? selected.filter((n) => n !== c.id)
                            : [...new Set([...selected, c.id])],
                        });
                        setRewrite(undefined);
                      }}
                    >
                      {t('Keep my wording')}
                    </button>
                  </div>
                </>
              ) : (
                <button
                  className="os-link"
                  disabled={!!rewrite}
                  onClick={() => setRewrite({ id: c.id, text: c.after })}
                >
                  <PencilLine size={13} />
                  {t('Edit suggestion')}
                </button>
              )}
              {c.reason && proposal.customized?.includes(c.id) && (
                <small>
                  {t('Edited by you. The explanation refers to the earlier suggestion.')}
                </small>
              )}
              {warnings(format, c.before, c.after).map((w) => (
                <strong className="os-warning" key={w}>
                  {t(w)}
                </strong>
              ))}
              {c.reason && <p>{c.reason}</p>}
              <Sources ids={c.sources} scope={scope} locate={locate} />
            </article>
          );
        })}
        {!manual && (
          <>
            <div className="os-heading">{t('Refine with AI')}</div>
            {!!voice && (
              <small>
                {t('Sample {{id}}', { id: voice })} · {t('Voice sample')}
              </small>
            )}
            <textarea
              value={feedback}
              rows={3}
              maxLength={4000}
              onChange={(e) => setFeedback(e.target.value)}
              placeholder={t('For example, keep the qualifiers and shorten the first sentence.')}
            />
            <small>
              {t(
                'Resend the original passages, current suggested wording and your feedback. The previous review remains available.',
              )}
            </small>
            <div className="os-line">
              <button
                disabled={!!rewrite || (!connect && !feedback.trim())}
                onClick={connect ?? (() => ask(feedback))}
              >
                {t(connect ? 'Connect a model' : 'Request another pass')}
              </button>
              {proposal.previous && (
                <button disabled={!!rewrite} onClick={() => propose(proposal.previous)}>
                  {t('Previous review')}
                </button>
              )}
            </div>
          </>
        )}
        <div className="os-line os-bottom">
          <button
            disabled={!!rewrite}
            onClick={() => {
              setFeedback('');
              propose(undefined);
            }}
          >
            {t(answer.changes.length ? 'Discard' : 'Back')}
          </button>
          {format === 'docx' && !!answer.changes.length && (
            <button disabled={!!rewrite || !selected.length} onClick={() => apply(true)}>
              {t('Export tracked')}
            </button>
          )}
          {!!answer.changes.length && (
            <button
              className="os-primary"
              disabled={!!rewrite || !selected.length}
              onClick={() => apply(false)}
            >
              <Check size={14} />
              {t('Apply')} {selected.length}
            </button>
          )}
        </div>
      </>
    );
  }
  const active = editing && scope[editing.index];
  if (editing && active?.editable && !active.styleOnly) {
    return (
      <>
        <div className="os-heading">
          {t('Manual revision')} · {active.label}
        </div>
        <p className="os-info os-original">{active.text}</p>
        <textarea
          autoFocus
          aria-label={t('Manual revision')}
          maxLength={12000}
          rows={10}
          value={editing.value}
          onChange={(e) => edit({ ...editing, value: e.target.value })}
        />
        <div className="os-line os-bottom">
          <button
            onClick={() => {
              edit(undefined);
              setManual(false);
            }}
          >
            {t('Cancel')}
          </button>
          <button
            className="os-primary"
            disabled={
              !editing.value.trim() ||
              editing.value === active.text ||
              /[\x00-\x1f]/.test(editing.value)
            }
            onClick={() => {
              const id = editing.index + 1;
              propose({
                manual: true,
                selected: [id],
                answer: {
                  summary: t('Manual revision'),
                  sources: [],
                  changes: [
                    { id, before: active.text, after: editing.value, reason: '', sources: [] },
                  ],
                },
              });
              edit(undefined);
              setManual(false);
            }}
          >
            {t('Compare changes')}
          </button>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="os-heading os-selection-summary">
        <ScanText size={17} />
        <span>{t('Selection')}</span>
        {!!scope.length && (
          <button
            className="os-link os-to-instructions"
            onClick={() => {
              promptField.current?.focus({ preventScroll: true });
              promptField.current?.scrollIntoView({ block: 'center' });
            }}
          >
            <ArrowDownToLine size={13} />
            {t('Prompt')}
          </button>
        )}
        <small>
          <span>
            {count} {t('Editable')}
          </span>{' '}
          ·{' '}
          <span>
            {scope.length - count - Number(!!voice)} {t('Reference')}
            {!!voice && ' · ' + t('Voice sample')}
          </span>
        </small>
      </div>
      {format !== 'pdf' && !reviewOnly && !reading && (
        <div className="os-line">
          <button
            disabled={dirty || !available}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => capture(true)}
          >
            <PencilLine size={14} />
            {t('Edit selection')}
          </button>
          <button
            disabled={dirty || !available}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => capture(false)}
          >
            <BookOpen size={14} />
            {t('Reference')}
          </button>
          {format === 'xlsx' && !scope.length && (
            <button
              disabled={dirty || !available}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => capture(false, true)}
              title={t(
                'Select a rectangle with headers on one sheet. Use 2–24 columns and up to 80 populated cells.',
              )}
            >
              <Presentation size={14} />
              {t('Range to slide')}
            </button>
          )}
        </div>
      )}
      {!scope.length ? (
        <div className="os-empty">
          <p>
            {t(
              dirty
                ? 'Save changes before selecting'
                : reading
                  ? 'Select text or a paragraph number in reading view.'
                  : reviewOnly
                    ? 'Choose a comment or add a passage from Navigate.'
                    : format === 'docx'
                      ? 'Select a sentence or place the cursor in a paragraph.'
                      : format === 'xlsx'
                        ? 'Select populated cells in the workbook.'
                        : format === 'pdf'
                          ? 'Choose a comment or add a passage from the PDF.'
                          : 'Select a slide, text box or text range.',
            )}
          </p>
          <button className="os-link" disabled={dirty} onClick={browse}>
            {t(format === 'docx' ? 'Browse sections and thesis checks' : 'Browse document content')}{' '}
            ↗
          </button>
        </div>
      ) : (
        <ReviewSelections
          pagination={pagination}
          scope={scope}
          locate={locate}
          remove={remove}
          edit={(i) => {
            setManual(true);
            edit({ index: i, value: scope[i].text });
          }}
        />
      )}
      {writing && <VoicePanel scope={scope} sample={sample} />}
      {!!voice && (
        <small>
          {t('Sent with the review for tone only. Excluded from edits, sources, chat and slides.')}
          {!count && <button onClick={() => sample(0)}>{t('Clear sample')}</button>}
        </small>
      )}
      {scope.length > Number(!!voice) && (
        <div className="os-line os-destinations">
          <button disabled={dirty} onClick={() => takeToChat(instruction)}>
            <MessagesSquare size={14} />
            {t('Continue in chat')}
          </button>
          {!images && (
            <button disabled={dirty} onClick={defense}>
              <Presentation size={14} />
              {t('Turn selections into defense slides')}
            </button>
          )}
          <small>
            {t(
              'Save excerpts and any crops as local attachments. Your question goes into the draft for you to send.',
            )}
          </small>
        </div>
      )}
      <div className="os-heading">{t('Ask about this selection')}</div>
      <div className="os-line">
        {hasChanges && (
          <button onClick={() => setPrompt(t(summarizeChanges))}>{t('Summarize changes')}</button>
        )}
        {hasFeedback &&
          format !== 'pdf' &&
          feedbackPrompts.map(
            (text, i) =>
              (i !== 1 || !!count) && (
                <button
                  key={text}
                  onClick={() => setPrompt(t(i === 2 && hasChanges ? responseWithChanges : text))}
                >
                  {t(['Revision checklist', 'Revise with feedback', 'Draft a response'][i])}
                </button>
              ),
          )}
        {writing && count > 0 && <button onClick={natural}>{t('Keep my voice')}</button>}
        {prompts[format].map((text, i) => (
          <button disabled={pending} key={text} onClick={() => setPrompt(t(text))}>
            {t(titles[format][i])}
          </button>
        ))}
      </div>
      <textarea
        ref={promptField}
        aria-label={t('Ask about this selection')}
        value={instruction}
        disabled={pending}
        onChange={(e) => setPrompt(e.target.value)}
        rows={4}
        maxLength={4000}
        placeholder={t('What should change? What should stay the same?')}
      />
      <small>
        {t(
          images
            ? 'Asking sends the shown crops, full selected excerpts and instructions to the model.'
            : 'Asking sends the full selected excerpts, including collapsed text, and your instructions. Review changes before applying.',
        )}
      </small>
      {visionMissing && (
        <small className="os-warning">
          {t('Enable image input for a vision-capable model in Settings before sending images')}
        </small>
      )}
      <div className="os-line os-bottom os-ask-footer">
        {connect ? (
          <small>{t('Manual edits work offline.')}</small>
        ) : (
          <small title={model}>{model}</small>
        )}
        {pending ? (
          <button onClick={cancel}>
            <LoaderCircle size={14} className="spin" />
            {t('Stop')}
          </button>
        ) : connect || visionMissing ? (
          <button className="os-primary os-connect" onClick={connect ?? configure}>
            {t(connect ? 'Connect a model' : 'Model settings')}
          </button>
        ) : (
          <button
            className="os-primary"
            disabled={dirty || !scope.length || !instruction.trim() || (!!voice && !count)}
            onClick={() => ask(instruction)}
          >
            <Send size={14} />
            {t(count ? 'Get suggestions' : 'Ask')}
          </button>
        )}
      </div>
    </>
  );
}
