import { useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { command, native } from '../host';

export function BrowserPanel() {
  const { t } = useTranslation();
  const [page, setPage] = useState<{ url: string; title: string; image: string } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      if (disposed) return;
      if (!document.hidden) {
        try {
          const next = await command<typeof page>('browser_preview');
          if (!disposed) {
            setPage(next);
            setError('');
          }
        } catch {
          if (!disposed) setError(t('Browser preview is temporarily unavailable.'));
        }
      }
      if (!disposed) timer = setTimeout(refresh, 1200);
    };
    if (native) void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [t]);
  return (
    <section className="browser-panel" aria-label={t('Controlled browser')}>
      {page ? (
        <>
          <div className="browser-address">
            <Globe size={13} />
            <span title={page.url}>{page.url}</span>
          </div>
          <div className="browser-preview">
            <img
              src={'data:image/jpeg;base64,' + page.image}
              alt={page.title || t('Controlled browser')}
            />
          </div>
          <p>
            {t(
              'Live view of the browser used by your assistant. You can also interact with its browser window.',
            )}
          </p>
        </>
      ) : (
        <div className="browser-panel-empty">
          <Globe size={30} />
          <h2>{t('Your assistant’s browser')}</h2>
          <p>
            {t('Ask your assistant to open a website. The same page will appear here as it works.')}
          </p>
        </div>
      )}
      {error && <p role="status">{error}</p>}
    </section>
  );
}
