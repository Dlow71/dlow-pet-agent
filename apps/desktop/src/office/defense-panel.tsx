import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Presentation, Trash2 } from 'lucide-react';
import type { DefenseSlide } from '../../../../packages/contracts/src/defense';
import type { Slice } from './document';

type Props = {
  slides: DefenseSlide[];
  scope: Slice[];
  update: (slides?: DefenseSlide[]) => void;
  pending: boolean;
  ask: (text: string) => void;
  cancel: () => void;
  create: () => void;
  model: string;
  connect?: () => void;
};

const single = (s: string) => s.replace(/\s+/g, ' ').trim();
function clip(s: string, limit: number) {
  const line = single(s);
  if (line.length <= limit) return line;
  return line.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

export function DefensePanel({
  connect,
  scope,
  slides,
  update,
  ask,
  create,
  model,
  pending,
  cancel,
}: Props) {
  const { t } = useTranslation();
  const [text, setText] = useState(
    t('Prepare a five-minute defense. Cover the question, method, evidence and limitations.'),
  );
  const patch = (index: number, fields: Partial<DefenseSlide>) =>
    update(slides.map((p, i) => (index === i ? { ...p, ...fields } : p)));
  function move(i: number, j: number) {
    const next = [...slides];
    [next[i], next[j]] = [next[j], next[i]];
    update(next);
  }
  function fromSelections() {
    update(
      scope.slice(0, 12).map((s, i) => {
        const parts = single(s.text)
          .split(/(?<=[。！？；])|(?<=\.)\s+/)
          .filter(Boolean);
        return {
          title: clip(parts[0], 58),
          takeaway: clip(parts[1] || s.display || s.text, 104),
          points: (parts.length > 2 ? parts.slice(2, 5) : [s.label]).map((p) => clip(p, 80)),
          notes: clip(s.text, 1200),
          sources: [i + 1],
        };
      }),
    );
  }
  return (
    <>
      <div className="os-heading">
        <Presentation size={17} />
        {t('Defense deck')}
      </div>
      {!slides.length ? (
        <>
          <div className="os-info">
            {t(
              'Every slide needs a source. Verify the outline and notes before creating an editable presentation.',
            )}
          </div>
          <div className="os-scope">
            {scope.map((s, i) => (
              <details key={s.key}>
                <summary>
                  {i + 1} · {s.label}
                </summary>
                <p>
                  {s.text} {s.display}
                </p>
              </details>
            ))}
          </div>
          <textarea
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={4000}
            disabled={pending}
          />
          <small>
            {t(
              'Only the listed passages and instruction go to the selected model. Changes require review.',
            )}{' '}
            {!connect && <>· {model}</>}
          </small>
          {pending ? (
            <button onClick={cancel}>{t('Stop')}</button>
          ) : (
            <>
              <button
                className="os-primary"
                disabled={!connect && !text.trim()}
                onClick={connect ?? (() => ask(text))}
              >
                {t(connect ? 'Connect a model' : 'Plan slides with AI')}
              </button>
              <button onClick={fromSelections}>{t('Start locally from excerpts')}</button>
              <small>
                {t(
                  'Local mode splits the first 12 excerpts into slides, without a model. Check shortened text.',
                )}
              </small>
            </>
          )}
        </>
      ) : (
        <>
          <small>{t('Review each claim. Source labels will be included in speaker notes.')}</small>
          {slides.map((page, i) => (
            <article className="os-block os-slide" key={i}>
              <div className="os-line">
                <strong>
                  {i + 1} / {slides.length}
                </strong>
                <span className="os-space" />
                <button disabled={!i} aria-label={t('Move up')} onClick={() => move(i, i - 1)}>
                  <ChevronUp size={14} />
                </button>
                <button
                  disabled={i === slides.length - 1}
                  aria-label={t('Move down')}
                  onClick={() => move(i, i + 1)}
                >
                  <ChevronDown size={14} />
                </button>
                <button
                  aria-label={t('Remove')}
                  onClick={() => update(slides.filter((_, j) => i !== j))}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              <input
                aria-label={t('Slide title')}
                placeholder={t('Slide title')}
                value={page.title}
                maxLength={58}
                onChange={(e) => patch(i, { title: e.target.value })}
              />
              <textarea
                aria-label={t('Key takeaway')}
                placeholder={t('Key takeaway')}
                rows={2}
                value={page.takeaway}
                maxLength={104}
                onChange={(e) => patch(i, { takeaway: e.target.value.replace(/\n/g, ' ') })}
              />
              <small>{t('Up to three points, one per line, 80 characters each')}</small>
              <textarea
                aria-label={t('Supporting points')}
                rows={3}
                value={page.points.join('\n')}
                onChange={(e) => patch(i, { points: e.target.value.split('\n') })}
              />
              <details>
                <summary>{t('Speaker notes')}</summary>
                <textarea
                  rows={5}
                  value={page.notes}
                  maxLength={1200}
                  onChange={(e) => patch(i, { notes: e.target.value.replace(/\n/g, ' ') })}
                />
              </details>
              {page.sources.map((id) => (
                <details key={id}>
                  <summary>
                    [{id}] {scope[id - 1].label}
                  </summary>
                  <p>
                    {scope[id - 1].text} {scope[id - 1].display}
                  </p>
                </details>
              ))}
            </article>
          ))}
        </>
      )}
      <div className="os-line os-bottom">
        <button
          disabled={pending}
          onClick={() => {
            if (!slides.length || window.confirm(t('Discard this outline?'))) update(undefined);
          }}
        >
          {t('Back')}
        </button>
        {!!slides.length && (
          <button className="os-primary" onClick={create}>
            {t('Create editable PPTX')}
          </button>
        )}
      </div>
    </>
  );
}
