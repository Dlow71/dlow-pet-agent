import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  FileDiff,
  BookOpen,
  X,
  PencilLine,
  Send,
  ScanText,
  LoaderCircle,
  Presentation,
} from 'lucide-react';
import type {
  OfficeAnswer,
  OfficeFormat,
  OfficeChange,
} from '../../../../packages/contracts/src/office';
import { warnings, type Slice } from './document';

export type Proposal = {
  answer: OfficeAnswer;
  manual: boolean;
  selected: number[];
  previous?: Proposal;
  customized?: number[];
};
type Props = {
  format: OfficeFormat;
  scope: Slice[];
  previews: OfficeChange[];
  proposal?: Proposal;
  model: string;
  connect?: () => void;
  pending: boolean;
  dirty: boolean;
  available: boolean;
  capture: (editable: boolean) => void;
  browse: () => void;
  remove: (i: number) => void;
  locate: (s: Slice) => void;
  setManual: (active: boolean) => void;
  defense: () => void;
  ask: (text: string) => void;
  cancel: () => void;
  propose: (value?: Proposal) => void;
  apply: (tracked: boolean) => void;
};
const prompts = {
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
          <button className="os-excerpt" onClick={() => locate(scope[i - 1])}>
            {scope[i - 1].text} {scope[i - 1].display}
          </button>
        </details>
      ))}
    </>
  );
}

export function Review({
  connect,
  previews,
  setManual,
  format,
  scope,
  model,
  proposal,
  pending,
  dirty,
  available,
  propose,
  defense,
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
  const [prompt, setPrompt] = useState('');
  const [editing, edit] = useState<{ index: number; value: string }>();
  const count = scope.filter((p) => p.editable).length;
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
            <del>{c.before}</del>
            <ins>{c.after}</ins>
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
              <del>{c.before}</del>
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
                <>
                  <ins>{c.after}</ins>
                  <button
                    className="os-link"
                    disabled={!!rewrite}
                    onClick={() => setRewrite({ id: c.id, text: c.after })}
                  >
                    <PencilLine size={13} />
                    {t('Edit suggestion')}
                  </button>
                </>
              )}
              {proposal.customized?.includes(c.id) && (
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
  if (editing && active?.editable) {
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
      <div className="os-heading">
        <ScanText size={17} />
        {t('Selection')}
        <small>
          {count} {t('Editable')} · {scope.length - count} {t('Reference')}
        </small>
      </div>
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
      </div>
      {!scope.length ? (
        <div className="os-empty">
          <p>
            {t(
              dirty
                ? 'Save changes before selecting'
                : format === 'docx'
                  ? 'Select a sentence or place the cursor in a paragraph.'
                  : format === 'xlsx'
                    ? 'Select populated cells in the workbook.'
                    : 'Select a slide, text box or text range.',
            )}
          </p>
          <button className="os-link" disabled={dirty} onClick={browse}>
            {t(format === 'docx' ? 'Browse sections and thesis checks' : 'Browse document content')}{' '}
            ↗
          </button>
        </div>
      ) : (
        <div className="os-scope">
          {scope.map((p, i) => (
            <article key={p.key} className="os-block">
              <div className="os-line">
                <button className="os-link" onClick={() => locate(p)}>
                  {i + 1} · {p.label}
                </button>
                <small>{t(p.editable ? 'Editable' : 'Reference')}</small>
                {p.editable && (
                  <button
                    aria-label={t('Manual revision')}
                    title={t('Manual revision')}
                    disabled={pending}
                    onClick={() => {
                      setManual(true);
                      edit({ index: i, value: p.text });
                    }}
                  >
                    <PencilLine size={13} />
                  </button>
                )}
                <button disabled={pending} aria-label={t('Remove')} onClick={() => remove(i)}>
                  <X size={14} />
                </button>
              </div>
              <p>{p.text}</p>
              {p.display && (
                <small>
                  {t('Displayed value')} · {p.display}
                </small>
              )}
            </article>
          ))}
        </div>
      )}
      {scope.length > 0 && (
        <button disabled={dirty} onClick={defense}>
          <Presentation size={14} />
          {t('Turn selections into defense slides')}
        </button>
      )}
      <div className="os-heading">{t('Ask about this selection')}</div>
      <div className="os-line">
        {prompts[format].map((text, i) => (
          <button disabled={pending} key={text} onClick={() => setPrompt(t(text))}>
            {t(titles[format][i])}
          </button>
        ))}
      </div>
      <textarea
        value={prompt}
        disabled={pending}
        onChange={(e) => setPrompt(e.target.value)}
        rows={4}
        maxLength={4000}
        placeholder={t('What should change? What should stay the same?')}
      />
      <small>
        {t(
          'Only the listed passages and instruction go to the selected model. Changes require review.',
        )}
      </small>
      <div className="os-line os-bottom">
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
        ) : connect ? (
          <button className="os-primary os-connect" onClick={connect}>
            {t('Connect a model')}
          </button>
        ) : (
          <button
            className="os-primary"
            disabled={dirty || !scope.length || !prompt.trim()}
            onClick={() => ask(prompt)}
          >
            <Send size={14} />
            {t(count ? 'Get suggestions' : 'Ask')}
          </button>
        )}
      </div>
    </>
  );
}
