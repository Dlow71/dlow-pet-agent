import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type MouseEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { FileImage, ZoomIn, ZoomOut } from 'lucide-react';
import type { Piece } from './document';
import { processFile } from './jobs';
import type { Thumbnail } from './slide-images';

export function pictureParagraph(piece: Piece) {
  if (
    !piece.contents &&
    piece.at.kind === 'docx' &&
    piece.at.story === 'body' &&
    piece.sourceParagraph &&
    piece.text.trim() === '\ufffc'
  )
    return piece.sourceParagraph;
}

type Images = Map<number, Thumbnail | null>;

// Keep one short queue per open reader. Page changes abort the old worker,
// including during a jump to a different comment. Paragraph IDs are scoped
// to the exact bytes, never the filename or the picture's gallery position.
export function useReaderPictures(
  paper: Uint8Array,
  page: number,
  area: RefObject<HTMLElement | null>,
) {
  const cache = useMemo<Images>(() => new Map(), [paper]);
  const [display, paint] = useState<{ source: Images; items: Images }>();
  useEffect(() => {
    const root = area.current;
    const slots = root?.querySelectorAll<HTMLElement>('[data-reader-picture]');
    if (!root || !slots?.length) return;
    const controller = new AbortController();
    const near = new Set<number>();
    let working = false;
    let timer: number | undefined;
    const update = () => {
      if (controller.signal.aborted) return;
      const items: Images = new Map();
      for (const id of near) {
        const image = cache.get(id);
        if (image !== undefined) items.set(id, image);
      }
      paint({ source: cache, items });
      if (working) return;
      window.clearTimeout(timer);
      const batch = Array.from(near)
        .filter((id) => !cache.has(id))
        .slice(0, 3);
      if (batch.length) timer = window.setTimeout(() => void fetchBatch(batch), 85);
    };
    const fetchBatch = async (paragraphs: number[]) => {
      if (controller.signal.aborted) return;
      working = true;
      let images: Thumbnail[] = [];
      try {
        const { figures } = await processFile(
          { name: 'reader.docx', bytes: paper, figures: { kind: 'reading', paragraphs } },
          controller.signal,
        );
        if (figures && 'items' in figures) images = figures.items;
      } catch {
        // An unsupported object can still be inspected on its original page.
      }
      if (controller.signal.aborted) return;
      for (const id of paragraphs) cache.set(id, images.find((f) => f.paragraph === id) ?? null);
      for (const id of cache.keys()) {
        if (cache.size <= 6) break;
        if (!near.has(id)) cache.delete(id);
      }
      working = false;
      update();
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const hit of entries) {
          const id = Number((hit.target as HTMLElement).dataset.readerPicture);
          if (hit.isIntersecting) near.add(id);
          else near.delete(id);
        }
        update();
      },
      { root, rootMargin: '120px 0px' },
    );
    slots.forEach((slot) => observer.observe(slot));
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      observer.disconnect();
    };
  }, [paper, page, area, cache]);
  return display?.source === cache ? display.items : undefined;
}

export function ReaderPicture({
  paragraph,
  image,
  label,
  current,
}: {
  paragraph: number;
  image: Thumbnail | null | undefined;
  label: string;
  current: boolean;
}) {
  const { t } = useTranslation();
  const [large, enlarge] = useState(false);
  const action = t(large ? 'Reduce picture' : 'Enlarge picture');
  const id = useId();
  const frame = useRef<HTMLDivElement>(null);
  const point = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    left: number;
    top: number;
    moved: boolean;
  } | null>(null);
  const changeZoom = (e: MouseEvent<HTMLButtonElement>) => {
    if (!image || !frame.current) return;
    const rect = frame.current.getBoundingClientRect();
    // The magnifier label also forwards real pointer clicks to the button.
    // Only use coordinates that came from inside the picture frame.
    const inside =
      e.detail &&
      e.clientX >= rect.left &&
      e.clientX < rect.right &&
      e.clientY >= rect.top &&
      e.clientY < rect.bottom;
    if (large && inside && drag.current?.moved) return;
    if (!large) {
      // The preview uses object-fit: contain. Ignore the letterbox when
      // mapping a click back to the image. Keyboard zoom starts centrally.
      const ratio = Math.min(rect.width / image.width, rect.height / image.height);
      const fraction = (offset: number, size: number) =>
        Math.max(0, Math.min(1, 0.5 + offset / (size * ratio)));
      point.current = inside
        ? {
            x: fraction(e.clientX - rect.left - rect.width / 2, image.width),
            y: fraction(e.clientY - rect.top - rect.height / 2, image.height),
          }
        : { x: 0.5, y: 0.5 };
    }
    enlarge(!large);
  };
  useLayoutEffect(() => {
    const area = frame.current;
    const focus = point.current;
    if (!area || !focus) return;
    if (large) {
      area.scrollLeft = focus.x * area.scrollWidth - area.clientWidth / 2;
      area.scrollTop = focus.y * area.scrollHeight - area.clientHeight / 2;
      area.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else {
      area.scrollTo(0, 0);
      point.current = null;
      drag.current = null;
    }
  }, [large]);

  return (
    <figure className="os-reading-figure" data-reader-picture={paragraph} data-current={current}>
      <label htmlFor={id} title={image ? action : undefined}>
        <small>{label}</small>
        {image && (large ? <ZoomOut size={16} /> : <ZoomIn size={16} />)}
      </label>
      <div ref={frame} className="os-reading-image" data-enlarged={large}>
        {image ? (
          <button
            id={id}
            type="button"
            title={large ? t('Drag to pan, click to reduce') : action}
            aria-label={action}
            aria-expanded={large}
            onClick={changeZoom}
            onPointerDown={(e) => {
              const area = frame.current;
              if (!e.isPrimary || e.button !== 0 || !area || !large) return;
              drag.current = {
                id: e.pointerId,
                x: e.clientX,
                y: e.clientY,
                left: area.scrollLeft,
                top: area.scrollTop,
                moved: false,
              };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const start = drag.current,
                area = frame.current;
              if (!start || start.id !== e.pointerId || !(e.buttons & 1) || !area || !large) return;
              const dx = e.clientX - start.x,
                dy = e.clientY - start.y;
              if (!start.moved && Math.hypot(dx, dy) < 4) return;
              start.moved = true;
              area.scrollTo(start.left - dx, start.top - dy);
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
            onKeyDown={(e) => {
              if (large && e.key === 'Escape' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.stopPropagation();
                enlarge(false);
              }
            }}
          >
            <img
              src={`data:image/${image.type};base64,${image.data}`}
              alt={image.alt || t('Document picture')}
              draggable={false}
            />
          </button>
        ) : (
          <span>
            <FileImage size={18} />
            {t(image === null ? 'Check this object in the original layout.' : 'Loading picture…')}
          </span>
        )}
      </div>
    </figure>
  );
}
