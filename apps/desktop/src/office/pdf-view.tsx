import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { sourceId, sourceInfo } from './source-list';
import { useTranslation } from 'react-i18next';
import {
  ChevronLeft,
  ChevronRight,
  Minus,
  Plus,
  MoveHorizontal,
  LoaderCircle,
  RotateCw,
  ScanLine,
  MessageSquareText,
  ArrowLeft,
  X,
} from 'lucide-react';
import type { PDFDocumentProxy, PDFPageProxy } from 'unpdf/pdfjs';
import type {
  DocumentFeedback,
  PageRegion,
  FeedbackEntry,
} from '../../../../packages/contracts/src/feedback';
import { openPdf } from '../../../../packages/capabilities/src/pdf-feedback';
import { feedbackKind } from './feedback';
import type { Piece, Slice } from './document';
import { rotateBounds, cropImage, markStacks, visualCrop, type Bounds } from './pdf-regions';

export type PageTarget = PageRegion & { id?: string };
export type PdfReference = {
  origin?: Slice['feedbackOrigin'];
  name: string;
  base: string;
  bytes: Uint8Array;
  feedback: DocumentFeedback;
  pieces: Piece[];
};
type Props = PdfReference & {
  back?: () => void;
  add: (s: Slice[], focus: boolean) => void;
  report: (error: unknown) => void;
  disabled: boolean;
  target?: PageTarget;
  showFeedback: (entry: FeedbackEntry) => void;
};

export default function PdfView({
  name,
  base,
  origin,
  bytes,
  feedback,
  pieces,
  target,
  showFeedback,
  back,
  add,
  report,
  disabled,
}: Props) {
  const { t } = useTranslation();
  const [document, setDocument] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(target?.page ?? 1);
  const [jump, setJump] = useState<string>();
  const [rotations, setRotations] = useState<Record<number, number>>({});
  const turns = rotations[page] ?? 0;
  const [capture, setCapture] = useState(false);
  const [selection, setSelection] = useState<Bounds>();
  const start = useRef<{ id: number; x: number; y: number } | undefined>(undefined);
  const [zoom, setZoom] = useState(1);
  const [rendered, setRendered] = useState('');
  const renderKey = page + '-' + turns;
  const [failed, setFailed] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const pages = feedback.pages ?? 1;
  const active = target?.page === page ? target.id : undefined;
  const mark = active
    ? feedback.entries.find((e) => e.id === active && e.pdf?.page === page)
    : undefined;
  const crop = visualCrop(mark);
  const stacks = useMemo(() => markStacks(feedback.entries, page), [feedback.entries, page]);
  const changePage = (n: number) => {
    setJump(undefined);
    if (Number.isInteger(n) && n >= 1 && n <= pages) setPage(n);
  };
  function point(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const unit = (v: number) => Math.min(1, Math.max(0, v));
    return {
      x: unit((e.clientX - rect.left) / rect.width),
      y: unit((e.clientY - rect.top) / rect.height),
    };
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    const a = start.current;
    if (!a || e.pointerId !== a.id) return;
    const b = point(e);
    const rect: Bounds = [
      Math.min(a.x, b.x),
      Math.min(a.y, b.y),
      Math.abs(a.x - b.x),
      Math.abs(a.y - b.y),
    ];
    setSelection(rect);
    return rect;
  }
  function reset() {
    start.current = undefined;
    setSelection(undefined);
    setCapture(false);
  }
  function stage(e: PointerEvent<HTMLDivElement>) {
    const rect = drag(e);
    if (!rect) return;
    reset();
    addRegion(rect);
  }
  function addRegion(rect: Bounds, annotation?: FeedbackEntry) {
    const canvas = holder.current?.querySelector('canvas');
    if (!canvas || rendered !== renderKey || disabled) return;
    try {
      const image = cropImage(canvas, rect);
      add(
        [
          {
            key:
              'crop-' +
              (annotation
                ? (origin ? sourceId(origin.source) + '-' : '') + base + '-' + annotation.id
                : crypto.randomUUID()),
            label: (origin ? sourceInfo(origin, t).shortName : name).slice(-160) + ' · p. ' + page,
            offset: 0,
            text:
              (annotation ? feedbackKind(annotation, t) + ' · ' : '') + t('Selected PDF region'),
            image,
            editable: false,
            feedback: true,
            feedbackId: annotation?.id,
            feedbackOrigin: origin,
            external: base,
            pdfPage: page,
          },
        ],
        true,
      );
    } catch (error) {
      report(error);
    }
  }
  useEffect(() => {
    reset();
  }, [renderKey, disabled]);
  useEffect(() => {
    if (!capture) return;
    const cancel = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        reset();
      }
    };
    window.addEventListener('keydown', cancel, true);
    return () => window.removeEventListener('keydown', cancel, true);
  }, [capture]);
  useEffect(() => {
    let disposed = false;
    let pdf: PDFDocumentProxy | undefined;
    void openPdf(bytes)
      .then((file) => {
        if (disposed) void file.loadingTask.destroy();
        else {
          pdf = file;
          setDocument(file);
        }
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
      if (pdf) void pdf.loadingTask.destroy();
    };
  }, [bytes]);
  useLayoutEffect(() => {
    if (target) changePage(target.page);
  }, [target]);
  useEffect(() => {
    if (!document) return;
    const host = holder.current!;
    let live = true;
    let task: ReturnType<PDFPageProxy['render']> | undefined;
    let current: PDFPageProxy | undefined;
    setFailed(false);
    setRendered('');
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollLeft = 0;
    void (async () => {
      const pdfPage = await document.getPage(page);
      if (!live) return;
      current = pdfPage;
      const base = pdfPage.getViewport({ scale: 1 });
      if (!(base.width > 0 && base.height > 0 && Number.isFinite(base.width + base.height)))
        throw new Error();
      // Render one bounded page. Fluid CSS scales it immediately while resizing,
      // without restarting rasterization on every pointer move.
      const viewport = pdfPage.getViewport({
        scale: Math.min(2000 / base.width, 3500 / base.height),
        rotation: (pdfPage.rotate + turns * 90) % 360,
      });
      const canvas = window.document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      task = pdfPage.render({ canvas, viewport });
      await task.promise;
      if (!live) return;
      host.replaceChildren(canvas);
      setRendered(renderKey);
    })().catch(() => {
      if (live) setFailed(true);
    });
    return () => {
      live = false;
      task?.cancel();
      current?.cleanup();
      host.replaceChildren();
    };
  }, [document, renderKey]);
  useLayoutEffect(() => {
    if (!active || rendered !== renderKey || !scroll.current) return;
    const element = scroll.current.querySelector<HTMLElement>('[data-active="true"]');
    element?.scrollIntoView({ block: 'center', inline: 'center' });
  }, [target, rendered, zoom, renderKey]);
  return (
    <div className="os-pdf-reader">
      <div className="os-pdf-controls">
        {back && (
          <button onClick={back} title={t('Back to Word')}>
            <ArrowLeft size={15} /> Word
          </button>
        )}
        <button
          title={t('Previous page')}
          aria-label={t('Previous page')}
          disabled={page === 1}
          onClick={() => changePage(page - 1)}
        >
          <ChevronLeft size={16} />
        </button>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            changePage(Number(jump));
          }}
        >
          <input
            aria-label={t('Page number')}
            value={jump ?? String(page)}
            inputMode="numeric"
            maxLength={3}
            onFocus={(e) => e.target.select()}
            onBlur={() => changePage(Number(jump))}
            onChange={(e) => setJump(e.target.value.replace(/\D/g, ''))}
          />
          <span>/ {pages}</span>
        </form>
        <button
          title={t('Next page')}
          aria-label={t('Next page')}
          disabled={page >= pages}
          onClick={() => changePage(page + 1)}
        >
          <ChevronRight size={16} />
        </button>
        <button
          title={t('Zoom out')}
          aria-label={t('Zoom out')}
          disabled={zoom <= 0.5}
          onClick={() => setZoom(zoom - 0.25)}
        >
          <Minus size={15} />
        </button>
        <button
          title={t('Fit page width')}
          aria-label={t('Fit page width')}
          onClick={() => setZoom(1)}
        >
          <MoveHorizontal size={15} />
          <span>{Math.round(zoom * 100)}%</span>
        </button>
        <button
          title={t('Zoom in')}
          aria-label={t('Zoom in')}
          disabled={zoom >= 3}
          onClick={() => setZoom(zoom + 0.25)}
        >
          <Plus size={15} />
        </button>
        <button
          title={t('Rotate page')}
          aria-label={t('Rotate page')}
          onClick={() => setRotations((old) => ({ ...old, [page]: (turns + 1) % 4 }))}
        >
          <RotateCw size={15} />
        </button>
        <button
          className="os-crop-action"
          aria-label={t(capture ? 'Cancel' : 'Select region')}
          disabled={disabled || rendered !== renderKey}
          aria-pressed={capture}
          title={t('Select a region for visual review')}
          onClick={() => (capture ? reset() : setCapture(true))}
        >
          {capture ? <X size={15} /> : <ScanLine size={15} />}
          <span>{t(capture ? 'Cancel' : 'Select region')}</span>
        </button>
      </div>
      {capture && (
        <div className="os-crop-hint">
          {t('Drag over a mark to preview the selected image before sending.')}
        </div>
      )}
      {!capture && mark && crop && rendered === renderKey && (
        <button
          className="os-crop-hint os-mark-snapshot"
          disabled={disabled}
          title={t('Preview locally before sending')}
          onClick={() => addRegion(rotateBounds(crop, turns), mark)}
        >
          <ScanLine size={14} /> {t('Add a crop of this mark to review')}
        </button>
      )}
      <div className="os-pdf-scroll" ref={scroll}>
        {failed ? (
          <div className="os-reading">
            <p className="os-info">
              {t('Page preview unavailable. Check the PDF in your reader.')}
            </p>
            {pieces
              .filter((p) => p.key.startsWith(page - 1 + '-'))
              .map((p) => (
                <p key={p.key}>{p.text}</p>
              ))}
          </div>
        ) : (
          rendered !== renderKey && (
            <div className="os-loading">
              <LoaderCircle size={19} className="spin" />
            </div>
          )
        )}
        <div
          className="os-pdf-sheet"
          hidden={failed || rendered !== renderKey}
          style={{ width: zoom * 100 + '%', maxWidth: zoom * 1100 + 'px' }}
        >
          <div ref={holder} />
          {stacks.map((group) => {
            const i = group.findIndex((e) => e.id === active);
            const e = group[Math.max(0, i)];
            const [x, y, w, h] = rotateBounds(e.pdf!.bounds!, turns);
            const label = [
              group.length > 1 && t('Overlapping marks. Click to cycle.'),
              feedbackKind(e, t),
              e.body || e.quote,
            ]
              .filter(Boolean)
              .join(' · ')
              .slice(0, 240);
            return (
              <button
                key={group[0].id}
                data-kind={e.kind}
                title={label}
                aria-label={label}
                data-active={active === e.id}
                data-mark={e.id}
                style={{
                  left: x * 100 + '%',
                  top: y * 100 + '%',
                  width: w * 100 + '%',
                  height: h * 100 + '%',
                }}
                onClick={() => showFeedback(group[(i + 1) % group.length])}
              >
                {group.length > 1 ? (
                  <span>{group.length}</span>
                ) : (
                  e.kind === 'comment' && <MessageSquareText size={16} />
                )}
              </button>
            );
          })}
          {capture && (
            <div
              className="os-region-select"
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return;
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                start.current = { id: e.pointerId, ...point(e) };
              }}
              onPointerMove={drag}
              onPointerUp={stage}
              onPointerCancel={reset}
            >
              {selection && (
                <div
                  style={{
                    left: selection[0] * 100 + '%',
                    top: selection[1] * 100 + '%',
                    width: selection[2] * 100 + '%',
                    height: selection[3] * 100 + '%',
                  }}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
