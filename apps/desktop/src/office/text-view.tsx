import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Piece } from './document';
import { leadingPictureSource } from './figure-index';

// Page the in-memory text so a long thesis never mounts all paragraphs at once.
export function useTextPage(pieces: Piece[], target?: { key: string }) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const block = 100;
  const pages = Math.ceil(pieces.length / block);
  useLayoutEffect(() => {
    if (!target) return;
    const index = pieces.findIndex((p) => p.key === target.key);
    if (index >= 0) setPage(Math.floor(index / block));
  }, [target, pieces]);
  useLayoutEffect(() => {
    const container = area.current;
    if (!container) return;
    const mark = container.querySelector('[data-current=true]');
    if (!mark) {
      container.scrollTop = 0;
      return;
    }
    mark.scrollIntoView({ block: 'center' });
    // A height or width change reflows the text. Keep this jump visible
    // until the reader starts scrolling away on purpose.
    const index = mark.querySelector<HTMLElement>('[data-text-index]')?.dataset.textIndex;
    const piece = index !== undefined && pieces[Number(index)];
    const ordinal = piece && leadingPictureSource(pieces, piece)?.sourceParagraph;
    const picture = ordinal && container.querySelector('[data-reader-picture="' + ordinal + '"]');
    const position = () => {
      const frame = container.getBoundingClientRect(),
        box = mark.getBoundingClientRect();
      if (picture) {
        // Include an adjacent image only if its caption and the marked
        // paragraph still fit. A large image must never hide the target.
        const start = picture.getBoundingClientRect().top;
        const room = frame.height - (box.bottom - start);
        if (start < box.top && room >= 12) {
          container.scrollTop += start - frame.top - Math.min(room / 2, 40);
          return;
        }
      }
      if (box.top < frame.top || box.bottom > frame.bottom)
        mark.scrollIntoView({ block: 'nearest' });
    };
    position();
    const fit = new ResizeObserver(position);
    const stop = () => fit.disconnect();
    fit.observe(container);
    const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
    events.forEach((event) => container.addEventListener(event, stop, { passive: true }));
    return () => {
      stop();
      events.forEach((event) => container.removeEventListener(event, stop));
    };
  }, [page, target, pieces]);
  const pager = pages > 1 && (
    <div className="os-line">
      <button disabled={!page} onClick={() => setPage(page - 1)}>
        {t('Previous page')}
      </button>
      <small>
        {page + 1} / {pages}
      </small>
      <button disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>
        {t('Next page')}
      </button>
    </div>
  );
  return { area, page, block, pager };
}

// A protected Word source never enters the editing engine.
export function TextView({
  pieces,
  target,
  restricted,
  quick,
}: {
  pieces: Piece[];
  target?: { key: string };
  restricted?: boolean;
  quick?: boolean;
}) {
  const { t } = useTranslation();
  const { area, page, block, pager } = useTextPage(pieces, target);
  return (
    <div className="os-reading" ref={area}>
      <p className="os-info">
        {t(
          quick
            ? 'Many review marks. Read the text now or open the editor for full layout and editing.'
            : restricted
              ? 'This Word file restricts editing. Showing the text and review marks only.'
              : 'Visual editor unavailable. You can still review indexed text.',
        )}
      </p>
      {pager}
      {pieces.slice(page * block, (page + 1) * block).map((p) => (
        <p key={p.key} data-current={target?.key === p.key}>
          <small>{p.label}</small> {p.text.replaceAll('\ufffc', '')}
        </p>
      ))}
      {pager}
    </div>
  );
}
