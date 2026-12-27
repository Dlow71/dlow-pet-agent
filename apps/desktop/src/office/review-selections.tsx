import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, PencilLine, X } from 'lucide-react';
import type { Slice } from './document';

export function canLocate(p: Slice) {
  return !p.external || !!(p.feedback || p.comparison || p.pdfPage);
}

// Let the rail own vertical scrolling. Measure the actual wrapped text, so
// short selections never gain an unnecessary expand button after a resize.
function SelectionText({ text }: { text: string }) {
  const { t } = useTranslation();
  const id = useId();
  const body = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [folded, setFolded] = useState(false);
  useLayoutEffect(() => {
    const node = body.current;
    if (!node || expanded) return;
    function measure() {
      if (node?.clientHeight) setFolded(node.scrollHeight > node.clientHeight + 1);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, expanded]);
  return (
    <div className="os-selection-text" data-expanded={expanded}>
      <p ref={body} id={id} dir="auto">
        {text}
      </p>
      {(folded || expanded) && (
        <button
          type="button"
          className="os-link"
          aria-controls={id}
          aria-expanded={expanded}
          onClick={() => {
            if (expanded) body.current?.parentElement?.scrollIntoView({ block: 'start' });
            setExpanded(!expanded);
          }}
        >
          {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          {t(expanded ? 'Collapse excerpt' : 'Expand excerpt')}
        </button>
      )}
    </div>
  );
}

const pageSize = 4;

// Keep pagination in the review panel, outside the conditional preview.
// A manual edit or an answer temporarily replaces the list.
export function useSelectionPage(length: number) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(length / pageSize));
  const current = Math.min(page, pages - 1);
  const previous = useRef(length);
  useLayoutEffect(() => {
    if (length > previous.current && previous.current > 0) setPage(pages - 1);
    else if (page !== current) setPage(current);
    previous.current = length;
  }, [length, pages, page, current]);
  return { current, pages, setPage };
}

export function ReviewSelections({
  scope,
  pagination,
  locate,
  edit,
  remove,
}: {
  scope: Slice[];
  pagination: ReturnType<typeof useSelectionPage>;
  locate: (s: Slice) => void;
  edit: (index: number) => void;
  remove: (index: number) => void;
}) {
  const { t } = useTranslation();
  const { current, pages, setPage } = pagination;
  const offset = current * pageSize;
  const nav = pages > 1 && (
    <div className="os-line os-scope-pages">
      <button disabled={!current} onClick={() => setPage(current - 1)}>
        {t('Previous page')}
      </button>
      <small role="status">
        {current + 1} / {pages}
      </small>
      <button disabled={current === pages - 1} onClick={() => setPage(current + 1)}>
        {t('Next page')}
      </button>
    </div>
  );
  return (
    <div className="os-scope">
      {nav}
      {scope.slice(offset, offset + pageSize).map((p, n) => {
        const i = offset + n;
        return (
          <article key={p.key} className="os-block">
            <div className="os-line os-selection-heading">
              {canLocate(p) ? (
                <button className="os-link" onClick={() => locate(p)}>
                  {i + 1} · {p.label}
                </button>
              ) : (
                <strong dir="auto">
                  {i + 1} · {p.label}
                </strong>
              )}
              <small>
                {t(p.styleOnly ? 'Voice sample' : p.editable ? 'Editable' : 'Reference')}
              </small>
              {p.editable && !p.styleOnly && (
                <button
                  aria-label={t('Manual revision')}
                  title={t('Manual revision')}
                  onClick={() => edit(i)}
                >
                  <PencilLine size={13} />
                </button>
              )}
              <button aria-label={t('Remove')} onClick={() => remove(i)}>
                <X size={14} />
              </button>
            </div>
            {p.image && (
              <img
                className="os-review-crop"
                alt={t('Selected PDF region')}
                src={'data:image/jpeg;base64,' + p.image}
              />
            )}
            <SelectionText text={p.text} />
            {p.display && (
              <small>
                {t('Displayed value')} · {p.display}
              </small>
            )}
          </article>
        );
      })}
      {pages > 1 && (
        <small>
          {t('All {{count}} selections are included, across all pages.', { count: scope.length })}
        </small>
      )}
    </div>
  );
}
