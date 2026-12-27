import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { revisionRuns } from './revision-diff';

type Props = { before: string; after: string; editing?: boolean };

// Reuse the spans as streamed suggestions arrive or checkboxes change.
// Scroll only these two text boxes, never the document or the whole rail.
export const RevisionPair = memo(function RevisionPair({ before, after, editing }: Props) {
  const { t } = useTranslation();
  const runs = useMemo(() => revisionRuns(before, after), [before, after]);
  const count = runs.filter((r) => r.change).length;
  const [focus, setFocus] = useState<{ runs: typeof runs; position: number }>();
  const current = focus?.runs === runs ? focus.position : 1;
  const select = (position: number) => setFocus({ runs, position });
  const root = useRef<HTMLDivElement>(null);
  const long = Math.max(before.length, after.length) > 100;
  const move = long && count > 1 && !editing;

  useLayoutEffect(() => {
    const pair = root.current;
    if (!pair || !long) return;
    const columns = Array.from(pair.querySelectorAll<HTMLElement>('del, ins'));
    const reveal = () => {
      for (const col of columns) {
        const mark = col.querySelector<HTMLElement>('[data-change="' + current + '"]');
        if (!mark) continue;
        const space = Math.max(0, col.clientHeight - mark.offsetHeight);
        col.scrollTop = Math.max(0, mark.offsetTop - Math.min(46, space / 2));
      }
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    columns.forEach((col) => observer.observe(col));
    return () => observer.disconnect();
  }, [runs, current, long, editing]);
  const body = (side: 'before' | 'after') =>
    runs.map((r, i) =>
      r.change ? (
        <span
          key={i}
          data-change={r.change}
          data-active={move && current === r.change}
          data-gap={!r[side]}
        >
          {r[side]}
        </span>
      ) : (
        r[side]
      ),
    );

  return (
    <div ref={root} className="os-revision-pair">
      {move && (
        <div className="os-line os-revision-nav">
          <span aria-live="polite">{t('Change {{n}} of {{count}}', { n: current, count })}</span>
          <button
            aria-label={t('Previous edit')}
            title={t('Previous edit')}
            disabled={current <= 1}
            onClick={() => select(current - 1)}
          >
            <ChevronUp size={14} />
          </button>
          <button
            aria-label={t('Next edit')}
            title={t('Next edit')}
            disabled={current >= count}
            onClick={() => select(current + 1)}
          >
            <ChevronDown size={14} />
          </button>
        </div>
      )}
      <del dir="auto" aria-label={t('Before change')} tabIndex={long ? 0 : undefined}>
        {body('before')}
      </del>
      {!editing && (
        <ins dir="auto" aria-label={t('After change')} tabIndex={long ? 0 : undefined}>
          {body('after')}
        </ins>
      )}
    </div>
  );
});
