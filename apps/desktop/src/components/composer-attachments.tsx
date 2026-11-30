import { useEffect, useState } from 'react';
import { FileText, Image, LoaderCircle, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Asset } from '@dlow-pet/contracts';
import type { Host } from '../use-host';
import { isImageAsset } from './image-preview';
import './attachments.css';

function Attachment({
  host,
  asset,
  source,
  onPreview,
  onRemove,
  disabled,
}: {
  host: Host;
  asset: Asset;
  source?: string;
  onPreview: () => void;
  onRemove: () => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const image = isImageAsset(asset);
  const [fallback, setFallback] = useState('');
  const [loading, setLoading] = useState(image && !source);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!image || source) return;
    let disposed = false;
    void host
      .act<{ type: string; src?: string }>('preview_asset', { id: asset.id, cursor: 0 })
      .then((result) => {
        if (!disposed && result?.type === 'image' && result.src) setFallback(result.src);
      })
      .catch(() => {
        /* The host reports read failures; keep the removable attachment. */
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [asset.id, host.act, image, source]);
  const src = source || fallback;
  return (
    <div className={`composer-attachment ${image ? 'image-attachment' : 'document-attachment'}`}>
      <button
        type="button"
        className="attachment-preview"
        aria-label={asset.name}
        title={asset.name}
        onClick={onPreview}
      >
        {image ? (
          src && !failed ? (
            <img
              className="selected-image-thumbnail"
              src={src}
              alt=""
              onError={() => setFailed(true)}
            />
          ) : loading ? (
            <LoaderCircle size={18} className="spin" />
          ) : (
            <Image size={22} strokeWidth={1.5} />
          )
        ) : (
          <>
            <FileText size={17} strokeWidth={1.6} />
            <span>{asset.name}</span>
          </>
        )}
      </button>
      <button
        type="button"
        className="attachment-remove"
        disabled={disabled}
        aria-label={t('Remove {{name}}', { name: asset.name })}
        title={t('Remove attachment')}
        onClick={onRemove}
      >
        <X size={12} strokeWidth={2} />
      </button>
    </div>
  );
}

export function ComposerAttachments({
  host,
  assets,
  previews,
  onPreview,
  onRemove,
  disabled,
}: {
  host: Host;
  assets: Asset[];
  previews: Record<string, string>;
  onPreview: (asset: Asset) => void;
  onRemove: (id: string) => void;
  disabled: boolean;
}) {
  if (!assets.length) return null;
  return (
    <div className="selected-files composer-attachments">
      {assets.map((asset) => (
        <Attachment
          key={asset.id}
          host={host}
          asset={asset}
          source={previews[asset.id]}
          disabled={disabled}
          onPreview={() => onPreview(asset)}
          onRemove={() => onRemove(asset.id)}
        />
      ))}
    </div>
  );
}
