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
  layoutOnly,
  toggleLayout,
  onPreview,
  onRemove,
  disabled,
}: {
  host: Host;
  asset: Asset;
  source?: string;
  layoutOnly: boolean;
  toggleLayout?: () => void;
  onPreview: () => void;
  onRemove: () => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const image = isImageAsset(asset);
  const vision = !!host.state?.settings.provider.vision;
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
      {toggleLayout && (
        <button
          type="button"
          className="attachment-mode"
          aria-pressed={layoutOnly}
          aria-label={t('Use {{name}} for local layout only', { name: asset.name })}
          title={t(
            layoutOnly
              ? 'For layout-only pictures, this turn shares only the file name, type and ID with the model. Word and PowerPoint can embed the original.'
              : vision
                ? 'Send this image to the model for visual analysis. Click to use it only for layout.'
                : 'This model cannot view images. Choose “Use in file” to insert PNG or JPEG in Word or PowerPoint.',
          )}
          disabled={disabled}
          onClick={toggleLayout}
        >
          {t(layoutOnly ? 'Layout only' : vision ? 'AI vision' : 'Use in file')}
        </button>
      )}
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
  layoutOnly,
  toggleLayout,
  onPreview,
  onRemove,
  disabled,
}: {
  host: Host;
  assets: Asset[];
  previews: Record<string, string>;
  layoutOnly: string[];
  toggleLayout: (id: string) => void;
  onPreview: (asset: Asset) => void;
  onRemove: (id: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  if (!assets.length) return null;
  const pictures = assets.filter((a) => /^(png|jpe?g|webp)$/.test(a.extension));
  const localCount = pictures.filter((asset) => layoutOnly.includes(asset.id)).length;
  const toModel = pictures.length - localCount;
  const office = host.state?.settings.capabilities.office;
  let hint = '';
  if (localCount && !office) hint = t('Enable Office files to use Layout only.');
  else if (toModel && !host.state?.settings.provider.vision)
    hint =
      office && !pictures.some((a) => a.extension === 'webp')
        ? t('Vision is off. Choose “Use in file” for layout only or switch models.')
        : t('Select a model with image input to send images.');
  else if (localCount)
    hint = toModel
      ? t('Only images marked “AI vision” will be sent to the model.')
      : t('Layout only sends the file name, type and ID this turn.');
  return (
    <div
      className="selected-files composer-attachments"
      data-pictures={assets.every(isImageAsset) ? assets.length : undefined}
    >
      {assets.map((asset) => (
        <Attachment
          key={asset.id}
          host={host}
          asset={asset}
          source={previews[asset.id]}
          layoutOnly={layoutOnly.includes(asset.id)}
          toggleLayout={
            (host.state?.settings.capabilities.office || layoutOnly.includes(asset.id)) &&
            /^(png|jpe?g)$/.test(asset.extension)
              ? () => toggleLayout(asset.id)
              : undefined
          }
          disabled={disabled}
          onPreview={() => onPreview(asset)}
          onRemove={() => onRemove(asset.id)}
        />
      ))}
      {hint && (
        <small className="attachment-mode-hint" role="status">
          {hint}
        </small>
      )}
    </div>
  );
}
