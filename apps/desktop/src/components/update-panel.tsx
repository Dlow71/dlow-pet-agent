import { useEffect, useRef, useState } from 'react';
import { CloudDownload, Download, ExternalLink, LoaderCircle, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { listen } from '../desktop-bridge';
import { command, native } from '../host';
import { FloatingPanel } from './floating-panel';
import './update-badge.css';

export interface UpdateStatus {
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
  mode?: 'auto' | 'manual-download' | 'disabled';
  downloadUrl?: string | null;
  checkedAt?: number | null;
}

function downloadPercent(status?: UpdateStatus): number | null {
  if (!status?.total || status.total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((status.downloaded / status.total) * 100)));
}

export function useAppUpdates() {
  const [status, setStatus] = useState<UpdateStatus>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!native) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<UpdateStatus>('app-update', ({ payload }) => {
      if (!disposed) {
        setError('');
        setStatus(payload);
      }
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

  return { status, error, pending, act };
}

export function UpdateBadge({ busy }: { busy: boolean }) {
  const { t } = useTranslation();
  const { status, error, pending, act } = useAppUpdates();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  const visible =
    Boolean(status) &&
    (['available', 'downloading', 'ready', 'installing'].includes(status!.phase) ||
      (['checking', 'error'].includes(status!.phase) && Boolean(status!.version)));

  useEffect(() => {
    if (!visible && open) setOpen(false);
  }, [visible, open]);

  if (!native || !visible || !status) return null;

  const percent = downloadPercent(status);
  const manual = status.mode === 'manual-download';
  const active = pending || ['checking', 'downloading', 'installing'].includes(status.phase);
  const pillClass =
    status.phase === 'downloading'
      ? 'update-pill downloading'
      : status.phase === 'ready'
        ? 'update-pill ready'
        : 'update-pill';

  const pillText =
    status.phase === 'downloading'
      ? percent !== null
        ? `${t('Update')} ${percent}%`
        : t('Downloading…')
      : status.phase === 'ready'
        ? t('Restart to update')
        : status.phase === 'installing'
          ? t('Installing…')
          : t('Update');

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={pillClass}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('Application updates')}
        data-update-phase={status.phase}
        onClick={() => setOpen((current) => !current)}
      >
        {(status.phase === 'downloading' || status.phase === 'installing') && (
          <LoaderCircle size={12} className="spin" />
        )}
        {status.phase === 'ready' && <RefreshCw size={12} />}
        <span>{pillText}</span>
      </button>
      <FloatingPanel
        open={open}
        anchor={trigger}
        onClose={() => setOpen(false)}
        label={t('Application updates')}
        width={340}
        align="start"
      >
        <div className="update-popover" role="dialog" aria-label={t('Application updates')}>
          <div className="update-popover-header">
            <div className="update-popover-title">
              <strong>
                {status.phase === 'ready'
                  ? t('Update ready to install')
                  : t('A new version is available')}
              </strong>
              <span className="update-version-trail">
                <span>v{status.currentVersion}</span>
                <span aria-hidden="true">→</span>
                <span className="update-version-badge">v{status.version ?? ''}</span>
              </span>
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label={t('Close')}
              onClick={() => setOpen(false)}
            >
              <X size={15} />
            </button>
          </div>

          {status.notes && <p className="update-popover-notes">{status.notes}</p>}

          {status.phase === 'available' && manual && (
            <p className="update-popover-hint">
              {t('This platform opens the installer download in your browser. Open the downloaded file to replace the app.')}
            </p>
          )}

          {status.phase === 'downloading' && (
            <div className="update-popover-progress" role="status">
              <p>
                {t('Downloading update…')} {(status.downloaded / 1048576).toFixed(1)} MB
                {status.total ? ` / ${(status.total / 1048576).toFixed(1)} MB` : ''}
                {percent !== null ? ` (${percent}%)` : ''}
              </p>
              <progress
                aria-label={t('Update download progress')}
                max={status.total || undefined}
                value={status.total ? status.downloaded : undefined}
              />
            </div>
          )}

          {status.phase === 'ready' && (
            <p className="update-popover-hint" role="status">
              {t('Update verified. Waven will back up your chats and reopen automatically. This may take a few minutes.')}
            </p>
          )}

          {status.phase === 'installing' && (
            <p className="update-popover-hint" role="status">
              {t('Installing update and restarting…')}
            </p>
          )}

          {status.phase === 'ready' && busy && (
            <p className="update-popover-error">
              {t('Finish or stop the current task before updating.')}
            </p>
          )}

          {(error || status.error) && (
            <p className="update-popover-error" role="alert">
              {t(error || status.error!)}
            </p>
          )}

          <p className="update-popover-hint">
            {t('Your conversations, settings and saved keys stay on this computer.')}
          </p>

          <div className="update-popover-actions">
            {status.phase !== 'installing' && (
              <button
                type="button"
                className="button small"
                onClick={() => setOpen(false)}
              >
                {t('Later')}
              </button>
            )}
            {(status.phase === 'available' || status.phase === 'error') && (
              <button
                type="button"
                className="button small primary"
                disabled={active}
                onClick={() => void act('download_update')}
              >
                {manual ? <ExternalLink size={14} /> : <Download size={14} />}
                {t(status.phase === 'error' ? 'Retry download' : manual ? 'Open download' : 'Download update')}
              </button>
            )}
            {status.phase === 'ready' && (
              <button
                type="button"
                className="button small primary"
                disabled={active || busy}
                onClick={() => void act('install_update')}
              >
                <RefreshCw size={14} />
                {t('Restart and update')}
              </button>
            )}
          </div>
        </div>
      </FloatingPanel>
    </>
  );
}

export function UpdatePanel({ busy, unsaved }: { busy: boolean; unsaved: boolean }) {
  const { t } = useTranslation();
  const { status, error, pending, act } = useAppUpdates();
  const manual = status?.mode === 'manual-download';
  const active = pending || ['checking', 'downloading', 'installing'].includes(status?.phase ?? '');
  return (
    <section className="preferences-section" aria-labelledby="application-updates">
      <h2 id="application-updates"><CloudDownload size={17} aria-hidden="true" />{t('Application updates')}</h2>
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
      {(status?.phase === 'available' || (status?.phase === 'error' && status.version)) && (
        <div>
          {manual && (
            <p className="muted">
              {t('This platform opens the installer download in your browser. Open the downloaded file to replace the app.')}
            </p>
          )}
          <button className="button" disabled={active} onClick={() => void act('download_update')}>
            {manual ? <ExternalLink size={15} /> : <Download size={15} />}
            {t(status.phase === 'error' ? 'Retry download' : manual ? 'Open download' : 'Download update')}
          </button>
        </div>
      )}
      {status?.phase === 'ready' && (
        <div>
          <p role="status">{t('Update verified. Waven will back up your chats and reopen automatically. This may take a few minutes.')}</p>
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
