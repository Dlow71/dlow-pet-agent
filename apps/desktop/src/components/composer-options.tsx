import { useRef, useState } from 'react';
import { Ellipsis, RefreshCw, Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FloatingPanel } from './floating-panel';

export function ComposerOptions({
  loading,
  disabled,
  onRefresh,
  onSettings,
}: {
  loading: boolean;
  disabled: boolean;
  onRefresh: () => void;
  onSettings: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="icon-button composer-options"
        aria-label={t('Composer options')}
        title={t('Composer options')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Ellipsis size={17} />
      </button>
      <FloatingPanel
        open={open}
        anchor={anchor}
        onClose={() => setOpen(false)}
        label={t('Composer options')}
        above
        width={224}
      >
        <div className="composer-options-menu" role="dialog" aria-label={t('Composer options')}>
          <button
            disabled={disabled || loading}
            onClick={() => {
              onRefresh();
              setOpen(false);
            }}
          >
            <RefreshCw size={15} className={loading ? 'spin' : ''} />
            {t('Refresh models')}
          </button>
          <button
            onClick={() => {
              setOpen(false);
              onSettings();
            }}
          >
            <Settings2 size={15} />
            {t('Model settings')}
          </button>
        </div>
      </FloatingPanel>
    </>
  );
}
