import { useLayoutEffect, useRef, useState } from 'react';
import { ImagePlus, FileImage, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { pictureBudget } from '../../../../packages/contracts/src/defense-pictures';
import { processFile } from './jobs';
import type { FigureJob, Illustrated, Thumbnail } from './slide-images';

type Page = { items: Thumbnail[]; offset: number; total: number; skipped: boolean };
type Props = {
  paper?: Uint8Array;
  image?: Illustrated;
  used: number;
  resetsLayout: boolean;
  update: (picture?: Illustrated) => void;
  loading: (value: boolean) => void;
};

const previews = new WeakMap<Uint8Array, Map<number, Page>>();
export function SlidePicturePicker({ paper, image, used, resetsLayout, update, loading }: Props) {
  const { t } = useTranslation();
  const [gallery, setGallery] = useState<Page>();
  const [message, report] = useState('');
  const [busy, setBusy] = useState(false);
  const task = useRef<AbortController | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);
  const current = useRef({ update, used });
  useLayoutEffect(() => {
    current.current = { update, used };
  }, [update, used]);
  useLayoutEffect(
    () => () => {
      task.current?.abort();
      loading(false);
    },
    [paper, loading],
  );

  async function open(job: FigureJob, file?: File) {
    const source = paper;
    if (job.kind === 'list' && source) {
      const cache = previews.get(source)?.get(job.offset);
      if (cache) {
        report('');
        setGallery(cache);
        return;
      }
    }
    task.current?.abort();
    const controller = new AbortController();
    task.current = controller;
    const { signal } = controller;
    setBusy(true);
    loading(true);
    report('');
    try {
      if (file && file.size > 12 * 1024 * 1024) throw new Error();
      const bytes = file ? new Uint8Array(await file.arrayBuffer()) : source;
      if (!bytes || signal.aborted) return;
      const { figures } = await processFile(
        { bytes, name: file ? 'picture' : 'paper.docx', figures: job },
        signal,
      );
      if (!figures || signal.aborted) return;
      if ('image' in figures) {
        if (current.current.used + figures.image.data.length > pictureBudget) {
          report('This deck is at its picture limit. Use a smaller image or remove another one.');
          return;
        }
        // The user can keep typing while the worker decodes. Apply to the
        // latest fields, and cancel entirely if the active page changed.
        current.current.update(figures.image);
        setGallery(undefined);
      } else if (source && job.kind === 'list') {
        const page = { ...figures, offset: job.offset };
        const pages = previews.get(source) ?? new Map<number, Page>();
        if (pages.size >= 3) pages.delete(pages.keys().next().value!);
        pages.set(job.offset, page);
        previews.set(source, pages);
        setGallery(page);
      }
    } catch {
      if (!signal.aborted)
        report(
          job.kind === 'list'
            ? 'Cannot read the document figures'
            : 'Choose a PNG or JPEG up to 12 MiB and 40 megapixels.',
        );
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        loading(false);
      }
    }
  }
  const choose = (offset: number) => void open({ kind: 'list', offset });
  const add = (file: File) => void open({ kind: 'file' }, file);
  return (
    <details
      className="os-illustrate"
      onPaste={(e) => {
        const file = e.clipboardData.files[0];
        if (file) {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.open = true;
          add(file);
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length) {
          e.stopPropagation();
          e.preventDefault();
          e.currentTarget.open = true;
          add(e.dataTransfer.files[0]);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <summary>
        {t(image ? 'Slide picture' : 'Add a picture')}
        {image && ' · ' + image.width + ' × ' + image.height}
      </summary>
      <div className="os-figure-body">
        {resetsLayout && <small>{t('Adding a picture switches this slide to Auto layout.')}</small>}
        {image && (
          <>
            <img
              className="os-picked-figure"
              alt={image.alt}
              src={`data:image/${image.type};base64,${image.data}`}
            />
            <label>
              {t('Alternative text')}
              <input
                value={image.alt}
                maxLength={240}
                onChange={(e) =>
                  update({ ...image, alt: e.target.value.replace(/[\p{Cc}]/gu, ' ') })
                }
              />
            </label>
          </>
        )}
        <div className="os-line">
          <input
            type="file"
            hidden
            ref={field}
            accept="image/png,image/jpeg"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) add(file);
              e.target.value = '';
            }}
          />
          {!!paper && (
            <button
              disabled={busy}
              onClick={() => (gallery ? setGallery(undefined) : choose(0))}
              aria-expanded={!!gallery}
            >
              <FileImage size={14} />
              {t('From this Word file')}
            </button>
          )}
          <button disabled={busy} onClick={() => field.current?.click()}>
            <ImagePlus size={14} />
            {t('Choose image')}
          </button>
          {image && (
            <button
              disabled={busy}
              aria-label={t('Remove picture')}
              title={t('Remove picture')}
              onClick={() => {
                report('');
                update();
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
        <small>
          {t(
            'Paste or drop a PNG or JPEG here. Pictures stay local and are included in the exported slides.',
          )}
        </small>
        {busy && <small role="status">{t('Preparing picture…')}</small>}
        {message && (
          <small className="os-warning" role="status">
            {t(message)}
          </small>
        )}
        {gallery && (
          <>
            <div className="os-gallery">
              {gallery.items.map((f) => (
                <button
                  disabled={busy}
                  key={f.position}
                  title={f.alt || '¶ ' + f.paragraph}
                  onClick={() => void open({ kind: 'select', offset: f.position })}
                >
                  <img alt="" src={`data:image/${f.type};base64,${f.data}`} />
                  <span>{f.alt || '¶ ' + f.paragraph}</span>
                </button>
              ))}
            </div>
            {!gallery.items.length && (
              <small>{t('No suitable inline pictures on this page.')}</small>
            )}
            {gallery.skipped && (
              <small>
                {t('Some pictures were skipped. Paste a screenshot to keep cropping and overlays.')}
              </small>
            )}
            {gallery.total > 6 && (
              <div className="os-line">
                <button
                  disabled={busy || !gallery.offset}
                  onClick={() => choose(gallery.offset - 6)}
                >
                  {t('Previous')}
                </button>
                <span>
                  {1 + gallery.offset / 6} / {Math.ceil(gallery.total / 6)}
                </span>
                <button
                  disabled={busy || gallery.offset + 6 >= gallery.total}
                  onClick={() => choose(gallery.offset + 6)}
                >
                  {t('Next')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </details>
  );
}
