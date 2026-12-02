import { useEffect, useRef, useState } from 'react';
import { Download, LoaderCircle, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Asset } from '@dlow-pet/contracts';
import type { Host } from '../use-host';
import './attachments.css';

export const isImageAsset = (asset: Asset) => /^(png|jpe?g|webp|gif)$/i.test(asset.extension);

export function ImagePreview({
  host,
  asset,
  onClose,
}: {
  host: Host;
  asset: Asset;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [retry, setRetry] = useState(0);
  const element = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    let disposed = false;
    setBusy(true);
    setError('');
    setSource('');
    void host
      .act<{ type: string; src?: string }>('preview_asset', { id: asset.id, cursor: 0 })
      .then((result) => {
        if (disposed) return;
        if (result?.type !== 'image' || !result.src)
          throw new Error(t('Image preview unavailable'));
        setSource(result.src);
      })
      .catch((error) => {
        if (disposed) return;
        setError(String(error));
        setBusy(false);
      });
    return () => {
      disposed = true;
    };
  }, [asset.id, host.act, retry, t]);
  useEffect(() => {
    const previous = document.activeElement;
    closeButton.current?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close.current();
      }
      if (event.key !== 'Tab') return;
      const controls =
        element.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
      if (!controls?.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => {
      window.removeEventListener('keydown', keyboard);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <div
      ref={element}
      className="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={asset.name}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="image-lightbox-toolbar">
        <button
          type="button"
          aria-label={t('Export file')}
          title={t('Export file')}
          onClick={() => {
            void host.act('export_asset', { id: asset.id }).catch(() => {});
          }}
        >
          <Download size={19} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          ref={closeButton}
          aria-label={t('Close')}
          title={t('Close')}
          onClick={onClose}
        >
          <X size={21} strokeWidth={1.7} />
        </button>
      </div>
      {source && !error && (
        <img
          className={`image-file-preview ${busy ? 'image-loading' : ''}`}
          src={source}
          alt={asset.name}
          draggable={false}
          onLoad={() => setBusy(false)}
          onError={() => {
            setError(t('Could not display this image.'));
            setBusy(false);
          }}
        />
      )}
      {busy && (
        <div className="image-lightbox-loading" role="status" aria-label={t('Reading file…')}>
          <LoaderCircle size={24} className="spin" />
        </div>
      )}
      {error && (
        <div className="image-lightbox-error">
          <p role="alert">{error}</p>
          <button type="button" onClick={() => setRetry((value) => value + 1)}>
            <RefreshCw size={15} />
            {t('Try again')}
          </button>
        </div>
      )}
    </div>
  );
}
