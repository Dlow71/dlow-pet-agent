import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Presentation, Trash2, Plus, Eye } from 'lucide-react';
import type { DraftSlide as DefenseSlide } from './defense-draft';
import type { SheetRange } from './slide-tables';
import { SlideTablePicker } from './slide-table-picker';
import { SlidePicturePicker } from './slide-picture-picker';
import {
  designSpecs,
  officeDesigns,
  slideLayout,
  slideLayouts,
} from '../../../../packages/contracts/src/office-design';
import {
  rangeSlide,
  excerptSlide,
  moveToNotes,
  splitNotes,
  type DeckView,
  type Proof,
} from './defense-draft';
import type { Slice } from './document';

type Props = {
  slides: DefenseSlide[];
  documentName: string;
  range?: SheetRange;
  paper?: Uint8Array;
  scope: Slice[];
  update: (slides?: DefenseSlide[]) => void;
  pending: boolean;
  ask: (text: string) => void;
  cancel: () => void;
  create: () => void;
  model: string;
  connect?: () => void;
  view: DeckView;
  viewPage: (v: Partial<DeckView>) => void;
  proofs: Proof[];
  narrow: boolean;
};

const designs = { academic: 'Academic', journal: 'Journal', brief: 'Briefing' };
const layouts = {
  auto: 'Auto layout',
  opening: 'Opening',
  statement: 'Statement',
  comparison: 'Compare two points',
  sequence: 'Ordered steps',
};
const label = (s: string) =>
  s.length > 54 ? s.slice(0, 53).replace(/[\uD800-\uDBFF]$/, '') + '…' : s;

export function DefensePanel({
  connect,
  documentName,
  range,
  paper,
  scope,
  slides,
  update,
  ask,
  create,
  model,
  pending,
  cancel,
  view,
  viewPage,
  proofs,
  narrow,
}: Props) {
  const { t } = useTranslation();
  const [text, setText] = useState(
    t('Prepare a five-minute defense. Cover the question, method, evidence and limitations.'),
  );
  const [imageBusy, setImageBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [removed, remember] = useState<{ page: DefenseSlide; index: number }>();
  const [undoDetails, setUndoDetails] = useState<{ page: DefenseSlide; next: DefenseSlide }>();
  const length = slides.length;
  const i = Math.max(0, Math.min(length - 1, view.index));
  const current = slides[i];
  const proof = proofs[i];
  const firstError = proofs.findIndex((p) => p.problem);
  const split = current && splitNotes(current);
  const replace = (fields: Partial<DefenseSlide>) => {
    setDiscard(false);
    update(slides.map((page, n) => (i === n ? { ...page, ...fields } : page)));
  };
  function changePages(next: DefenseSlide[], index: number) {
    setDiscard(false);
    update(next);
    viewPage({ index });
  }
  function move(j: number) {
    const copy = [...slides];
    [copy[i], copy[j]] = [copy[j], copy[i]];
    changePages(copy, j);
  }
  function insert(page: DefenseSlide, j: number) {
    changePages([...slides.slice(0, j), page, ...slides.slice(j)], Math.min(j, length));
  }
  function restore() {
    if (!removed) return;
    insert(removed.page, Math.min(removed.index, length));
    remember(undefined);
  }
  function remove() {
    remember({ page: current, index: i });
    changePages(
      slides.filter((_, n) => n !== i),
      Math.max(0, Math.min(i, length - 2)),
    );
  }
  function putInNotes() {
    const next = moveToNotes(current);
    setUndoDetails({ page: current, next });
    update(slides.map((s, n) => (n === i ? next : s)));
  }
  const warning = proof?.problem;
  const designChooser = (
    <div role="group" className="os-designs" aria-label={t('Presentation style')}>
      {officeDesigns.map((d) => (
        <button key={d} aria-pressed={view.design === d} onClick={() => viewPage({ design: d })}>
          <span
            aria-hidden="true"
            style={{
              background: '#' + designSpecs[d].cover.paper,
              color: '#' + designSpecs[d].cover.ink,
              fontFamily: d === 'journal' ? 'Georgia,serif' : 'Arial,sans-serif',
            }}
          >
            Aa
          </span>
          {t(designs[d])}
        </button>
      ))}
    </div>
  );
  return (
    <>
      <div className="os-heading">
        <Presentation size={17} />
        {t('Defense deck')}
      </div>
      {removed && length < 12 && (
        <div className="os-line os-undo-slide">
          <small>{t('Slide removed')}</small>
          <button onClick={restore}>{t('Undo removal')}</button>
        </div>
      )}
      {!current ? (
        <>
          <div className="os-info">
            {t(
              'Every slide needs a source. Verify the outline and notes before creating an editable presentation.',
            )}
          </div>
          <div className="os-scope os-deck-sources">
            {scope.map((s, n) => (
              <details key={s.key}>
                <summary>
                  {n + 1} · {s.label}
                </summary>
                <p>
                  {s.text} {s.display}
                </p>
              </details>
            ))}
          </div>
          {designChooser}
          {range && !pending && (
            <div className="os-range">
              <button
                className="os-primary"
                onClick={() => {
                  remember(undefined);
                  update([rangeSlide(range)]);
                  viewPage({ index: 0, groupRange: true });
                }}
              >
                {t('Make one slide from {{range}}', { range: range.source.label })}
              </button>
              <small>
                {t(
                  'Use the first row as headers. The slide uses displayed values, including rounding. Formulas stay in Excel.',
                )}
              </small>
            </div>
          )}
          <textarea
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label={t('Defense instructions')}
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
                onClick={
                  connect ??
                  (() => {
                    remember(undefined);
                    viewPage({ groupRange: false });
                    ask(text);
                  })
                }
              >
                {t(connect ? 'Connect a model' : 'Plan slides with AI')}
              </button>
              <button
                onClick={() => {
                  remember(undefined);
                  viewPage({ groupRange: false });
                  changePages(
                    scope.slice(0, 12).map((s, n) => excerptSlide(s, n + 1)),
                    0,
                  );
                }}
              >
                {t('Start locally from excerpts')}
              </button>
              <small>
                {t(
                  'Local drafting uses the first 12 excerpts. Details remain in the notes. Add a title if the first sentence is too long.',
                )}
              </small>
              {scope.length > 12 && (
                <small className="os-warning">
                  {t('Only 12 of {{count}} excerpts will be used locally.', {
                    count: scope.length,
                  })}
                </small>
              )}
            </>
          )}
        </>
      ) : (
        <>
          {designChooser}
          <div className="os-line os-slide-actions">
            <select
              className="os-select"
              value={i}
              aria-label={t('Current slide')}
              onChange={(e) => viewPage({ index: Number(e.target.value) })}
            >
              {slides.map((s, n) => (
                <option key={n} value={n}>
                  {proofs[n]?.problem ? '! ' : ''}
                  {n + 1} / {length} · {label(s.title) || t('Slide title')}
                </option>
              ))}
            </select>
            <button
              disabled={i === 0}
              aria-label={t('Move up')}
              title={t('Move up')}
              onClick={() => move(i - 1)}
            >
              <ChevronUp size={14} />
            </button>
            <button
              disabled={i === length - 1}
              aria-label={t('Move down')}
              title={t('Move down')}
              onClick={() => move(i + 1)}
            >
              <ChevronDown size={14} />
            </button>
            <button aria-label={t('Remove slide')} title={t('Remove slide')} onClick={remove}>
              <Trash2 size={14} />
            </button>
          </div>
          <div className="os-line os-slide-actions">
            <select
              className="os-select"
              aria-label={t('Slide layout')}
              disabled={!!current.table}
              value={current.layout ?? 'auto'}
              onChange={(e) => replace({ layout: slideLayout(e.target.value) })}
            >
              {slideLayouts
                .filter((d) => !current.picture || d === 'auto' || d === 'opening')
                .map((d) => (
                  <option key={d} value={d}>
                    {t(layouts[d])}
                  </option>
                ))}
            </select>
            <button onClick={() => viewPage({ preview: narrow || !view.preview })}>
              <Eye size={14} />
              {t(narrow || !view.preview ? 'Slide preview' : 'View source')}
            </button>
          </div>
          <article key={i} className="os-slide-edit">
            <label>
              {t('Slide title')}
              <textarea
                rows={2}
                aria-label={t('Slide title')}
                value={current.title}
                placeholder={t('A specific question or claim')}
                onChange={(e) => replace({ title: e.target.value.replace(/[\r\n\t]/g, ' ') })}
              />
            </label>
            <label>
              {t('Key takeaway')} <small>{t('Optional')}</small>
              <textarea
                rows={2}
                aria-label={t('Key takeaway')}
                value={current.takeaway}
                placeholder={t('Leave blank if the title says it all')}
                onChange={(e) => replace({ takeaway: e.target.value.replace(/[\r\n\t]/g, ' ') })}
              />
            </label>
            {!current.table && (
              <>
                <label>
                  {t('Supporting points')} <small>{t('Optional')}</small>
                  <textarea
                    rows={3}
                    aria-label={t('Supporting points')}
                    value={current.points.join('\n')}
                    onChange={(e) =>
                      replace({ points: e.target.value.replace(/\t/g, ' ').split('\n') })
                    }
                    placeholder={t('Up to three points, one per line, 80 characters each')}
                  />
                </label>
                {current.points.some((p) => p.trim()) && (
                  <button className="os-link" onClick={putInNotes}>
                    {t('Move points to notes')}
                  </button>
                )}
                {undoDetails?.next === current && (
                  <button
                    className="os-link"
                    onClick={() => {
                      replace(undoDetails.page);
                      setUndoDetails(undefined);
                    }}
                  >
                    {t('Restore points')}
                  </button>
                )}
                <SlidePicturePicker
                  key={i + '-' + length}
                  paper={paper}
                  image={current.picture}
                  resetsLayout={
                    !!current.layout && current.layout !== 'opening' && current.layout !== 'auto'
                  }
                  loading={setImageBusy}
                  used={slides.reduce(
                    (sum, s, n) => sum + (i === n ? 0 : (s.picture?.data.length ?? 0)),
                    0,
                  )}
                  update={(picture) =>
                    replace({
                      picture,
                      ...(picture && current.layout !== 'opening'
                        ? { layout: 'auto' as const }
                        : {}),
                    })
                  }
                />
              </>
            )}
            {!current.picture && (
              <SlideTablePicker
                key={i + '-' + length}
                documentName={documentName}
                paper={paper}
                range={range}
                choice={current.table}
                hasPoints={current.points.some((p) => p.trim())}
                movePoints={putInNotes}
                update={(table) =>
                  replace({ table, ...(table ? { layout: 'auto' as const } : {}) })
                }
              />
            )}
            <label>
              {t('Footnote and units')} <small>{t('Optional')}</small>
              <input
                type="text"
                aria-label={t('Footnote and units')}
                value={current.caption ?? ''}
                placeholder={t('Year, sample, units or a short source')}
                onChange={(e) => replace({ caption: e.target.value.replace(/[\r\n\t]/g, ' ') })}
              />
            </label>
            <label>
              {t('Speaker notes')}{' '}
              <small>
                {t('Optional')} · {current.notes.length} / 1200
              </small>
              <textarea
                rows={4}
                aria-label={t('Speaker notes')}
                placeholder={t('Sources are added automatically. Write what you want to say.')}
                value={current.notes}
                onChange={(e) => replace({ notes: e.target.value.replace(/\t/g, ' ') })}
              />
            </label>
            {!!split && length < 12 && (
              <button
                onClick={() =>
                  changePages([...slides.slice(0, i), ...split, ...slides.slice(i + 1)], i + 1)
                }
              >
                {t('Continue notes on a new slide')}
              </button>
            )}
            <details className="os-slide-sources">
              <summary>
                {t('Sources')} ·{' '}
                {current.sources.map((n) => '[' + n + ']').join(' ') || t('Choose sources')}
              </summary>
              <small>
                {t('Review each claim. Source labels will be included in speaker notes.')}
              </small>
              {scope.map((s, n) => {
                const checked = current.sources.includes(n + 1);
                return (
                  <div key={s.key}>
                    <label>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && current.sources.length >= 8}
                        onChange={() =>
                          replace({
                            sources: checked
                              ? current.sources.filter((x) => x !== n + 1)
                              : [...current.sources, n + 1],
                          })
                        }
                      />
                      <span>
                        [{n + 1}] {s.label}
                      </span>
                    </label>
                    <details>
                      <summary>{label(s.text)}</summary>
                      <p>
                        {s.text} {s.display}
                      </p>
                    </details>
                  </div>
                );
              })}
            </details>
            <button
              disabled={length >= 12}
              onClick={() =>
                insert({ title: '', takeaway: '', points: [], notes: '', sources: [] }, i + 1)
              }
            >
              <Plus size={14} />
              {t('Add slide')}
            </button>
          </article>
        </>
      )}
      <div className="os-line os-bottom os-deck-footer">
        {discard ? (
          <>
            <span>{t('Discard this outline?')}</span>
            <button onClick={() => setDiscard(false)}>{t('Cancel')}</button>
            <button onClick={() => update(undefined)}>{t('Discard')}</button>
          </>
        ) : (
          <>
            {warning && <small className="os-warning">{t(warning)}</small>}
            <button
              disabled={pending}
              onClick={() => {
                if (length) setDiscard(true);
                else update(undefined);
              }}
            >
              {t('Back to selections')}
            </button>
            {current &&
              (firstError >= 0 && firstError !== i ? (
                <button onClick={() => viewPage({ index: firstError })}>
                  {t('Review slide {{n}}', { n: firstError + 1 })}
                </button>
              ) : (
                <button className="os-primary" disabled={!!warning || imageBusy} onClick={create}>
                  {t('Create editable PPTX')}
                </button>
              ))}
          </>
        )}
      </div>
    </>
  );
}
