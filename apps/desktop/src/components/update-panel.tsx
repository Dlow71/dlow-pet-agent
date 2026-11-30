import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Download, LoaderCircle, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { command, native } from '../host';

interface UpdateStatus {
  phase:
    | 'idle'
    | 'checking'
    | 'available'
    | 'current'
    | 'downloading'
    | 'ready'
    | 'installing'
    | 'error';
  currentVersion: string;
  version?: string | null;
  notes?: string | null;
  downloaded: number;
  total?: number | null;
  error?: string | null;
}

export function UpdatePanel({ busy, unsaved }: { busy: boolean; unsaved: boolean }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<UpdateStatus>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!native) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<UpdateStatus>('app-update', ({ payload }) => {
      if (!disposed) setStatus(payload);
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    void command<UpdateStatus>('get_update_status')
      .then((value) => {
        if (!disposed) setStatus(value);
      })
      .catch((reason) => {
        if (!disposed) setError(String(reason));
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const act = async (method: string) => {
    setError('');
    setPending(true);
    try {
      const next = await command<UpdateStatus | undefined>(method);
      if (next) setStatus(next);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setPending(false);
    }
  };
  const active = pending || ['checking', 'downloading', 'installing'].includes(status?.phase ?? '');
  return (
    <section className="preferences-section" aria-labelledby="application-updates">
      <h2 id="application-updates">{t('Application updates')}</h2>
      <div className="setting-action-row">
        <div className="field-label">
          {t('Update to the latest version')}
          <small>{t('Your conversations, settings and saved keys stay on this computer.')}</small>
          {status?.currentVersion && (
            <small>
              {t('Current version')}: {status.currentVersion}
            </small>
          )}
        </div>
        <button
          className="button small"
          disabled={!native || active}
          onClick={() => void act('check_update')}
        >
          {status?.phase === 'checking' ? (
            <LoaderCircle size={14} className="spin" />
          ) : (
            <RefreshCw size={14} />
          )}
          {t(status?.phase === 'checking' ? 'Checking for updates…' : 'Check for updates')}
        </button>
      </div>
      {!native && <p className="muted">{t('Open the desktop application to install updates.')}</p>}
      {status?.phase === 'current' && <p role="status">{t('You are up to date.')}</p>}
      {status?.version && (
        <div className="update-release">
          <p>
            {t('Available version')}: <strong>{status.version}</strong>
          </p>
          {status.notes && <p className="update-notes">{status.notes}</p>}
        </div>
      )}
      {status?.phase === 'downloading' && (
        <div role="status">
          <p>
            {t('Downloading update…')} {(status.downloaded / 1048576).toFixed(1)} MB
            {status.total ? ` / ${(status.total / 1048576).toFixed(1)} MB` : ''}
          </p>
          <progress
            aria-label={t('Update download progress')}
            max={status.total || undefined}
            value={status.total ? status.downloaded : undefined}
          />
        </div>
      )}
      {status?.phase === 'available' && (
        <button className="button" disabled={active} onClick={() => void act('download_update')}>
          <Download size={15} />
          {t('Download update')}
        </button>
      )}
      {status?.phase === 'ready' && (
        <div>
          <p role="status">{t('Update downloaded and verified.')}</p>
          <button
            className="button primary"
            disabled={active || busy || unsaved}
            onClick={() => void act('install_update')}
          >
            <RefreshCw size={15} />
            {t('Restart and update')}
          </button>
          {(busy || unsaved) && (
            <p className="muted">
              {t('Save your settings and finish or stop the current task before updating.')}
            </p>
          )}
        </div>
      )}
      {status?.phase === 'installing' && (
        <p role="status">{t('Installing update and restarting…')}</p>
      )}
      {(error || status?.error) && <p role="alert">{t(error || status!.error!)}</p>}
    </section>
  );
}
