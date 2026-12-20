import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, ImagePlus, LoaderCircle, RefreshCw } from 'lucide-react';
import { command, native } from '../host';
import type { Host } from '../use-host';

type CanvasState = {
  connected: boolean;
  webOnly?: boolean;
  origin: string | null;
  userId: number | null;
  path?: string;
};
const connectionErrors = [
  'Wait for the active Canvas task before reconnecting',
  'Wait for the active Canvas task before switching pages',
  'Sign in to connect Canvas',
  'Canvas connection is not available. Update the platform service or sign in.',
  'Cannot reach the service',
  'Wait for the current task before changing this setting',
];

function canvasError(error: unknown) {
  // Electron wraps IPC failures. Only expose known, translated messages.
  const message = error instanceof Error ? error.message : String(error);
  return (
    connectionErrors.find((key) => message.endsWith(key)) ??
    'Could not connect Canvas. Retry the connection.'
  );
}

export function CanvasWorkspacePanel({
  host,
  visible,
  onSignIn,
}: {
  host: Host;
  visible: boolean;
  onSignIn: () => void;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'platform' | 'web' | null>(null);
  const connected = mode !== null;
  const [pending, setPending] = useState(false);
  const [path, setPath] = useState('/image');
  const [error, setError] = useState('');
  const surface = useRef<HTMLDivElement>(null);
  const signedIn = host.state?.account.status === 'signed_in';
  const userId = host.state?.account.user?.id;
  const request = useRef(0);
  const connect = useCallback(
    async (reuse = false) => {
      if (!native || !signedIn) return;
      const current = ++request.current;
      setPending(true);
      setError('');
      const restore = (state: CanvasState | null) => {
        if (!state || !userId || state.userId !== userId || !(state.connected || state.webOnly))
          return false;
        setMode(state.webOnly ? 'web' : 'platform');
        setPath(state.path ?? '/image');
        return true;
      };
      try {
        if (reuse) {
          const state = await command<CanvasState>('canvas_state');
          if (current !== request.current || restore(state)) return;
        }
        // The panel handles errors inline. host.act also emits a global toast.
        const state = await command<CanvasState>('account_open_canvas', {
          theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
        });
        if (current === request.current && !restore(state)) throw new Error('Canvas unavailable');
      } catch (error) {
        if (current !== request.current) return;
        const previous = await command<CanvasState>('canvas_state').catch(() => null);
        if (current !== request.current) return;
        if (!restore(previous)) setMode(null);
        setError(canvasError(error));
      } finally {
        if (current === request.current) setPending(false);
      }
    },
    [signedIn, userId],
  );
  useEffect(() => {
    setMode(null);
    setError('');
    setPending(false);
    setPath('/image');
  }, [signedIn, userId]);
  useEffect(() => {
    if (visible) void connect(true);
    return () => {
      request.current++;
    };
  }, [visible, connect]);
  useEffect(() => {
    if (!native || !visible || mode !== 'platform') return;
    let disposed = false;
    const timer = setInterval(() => {
      void command<CanvasState>('canvas_state')
        .then((state) => {
          if (!disposed && state.connected && state.userId === userId)
            setPath(state.path ?? '/image');
        })
        .catch(() => {});
    }, 1000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [visible, mode, userId]);
  const navigate = async (next: string) => {
    setPending(true);
    setError('');
    try {
      const state = await command<CanvasState>('canvas_navigate', { path: next });
      setPath(state.path ?? next);
    } catch (error) {
      setError(canvasError(error));
    } finally {
      setPending(false);
    }
  };
  useEffect(() => {
    if (!native) return;
    let frame = 0;
    let disposed = false;
    let last = '';
    let queue = Promise.resolve();
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = surface.current?.getBoundingClientRect();
        const blocked = !!document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"], .floating-panel-positioner:not([aria-hidden="true"])',
        );
        const show =
          visible &&
          connected &&
          signedIn &&
          !!rect &&
          rect.width > 1 &&
          rect.height > 1 &&
          !document.hidden &&
          !blocked;
        const args = {
          visible: show,
          theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
          bounds:
            show && rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
        };
        const key = JSON.stringify(args);
        if (key === last) return;
        last = key;
        queue = queue
          .then(async () => {
            if (!disposed) await command('canvas_layout', args);
          })
          .catch(() => {});
      });
    };
    const size = new ResizeObserver(update);
    if (surface.current) size.observe(surface.current);
    const overlays = new MutationObserver(update);
    overlays.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'hidden', 'aria-hidden', 'class', 'data-state'],
    });
    window.addEventListener('resize', update);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      size.disconnect();
      overlays.disconnect();
      window.removeEventListener('resize', update);
      document.removeEventListener('visibilitychange', update);
      void command('canvas_layout', { visible: false }).catch(() => {});
    };
  }, [visible, connected, signedIn]);
  return (
    <section className="canvas-workspace-panel" hidden={!visible}>
      {mode === 'web' ? (
        <div className="canvas-web-notice">
          <strong>{t('Canvas web')}</strong>
          <span>{t('Sign in here separately. Agent tools require a platform connection.')}</span>
        </div>
      ) : (
        <div className="canvas-workspace-toolbar">
          <nav className="canvas-mode-navigation" aria-label={t('Creative workspace')}>
            {[
              ['/image', 'Images'],
              ['/video', 'Video'],
              ['/canvas', 'Canvas'],
              ['/assets', 'Assets'],
            ].map(([route, label]) => (
              <button
                key={route}
                type="button"
                disabled={!connected || pending}
                aria-current={path.startsWith(route) ? 'page' : undefined}
                onClick={() => void navigate(route)}
              >
                {t(label)}
              </button>
            ))}
          </nav>
          {signedIn && connected && (
            <button className="button" disabled={pending} onClick={() => void connect()}>
              <RefreshCw size={14} />
              {t('Reconnect')}
            </button>
          )}
        </div>
      )}
      {error && connected && (
        <p className="canvas-connection-error" role="alert">
          {t(error)}
        </p>
      )}
      <div className="canvas-workspace-surface" ref={surface} aria-label={t('Canvas workspace')}>
        {!connected && (
          <div className="canvas-workspace-empty">
            <ImagePlus size={36} strokeWidth={1.3} />
            <h1>{t('Make room for your ideas.')}</h1>
            {error ? (
              <p role="alert">{t(error)}</p>
            ) : (
              <p>{t('Images, video and canvas tools, connected to your DLOWAPI account.')}</p>
            )}
            {pending ? (
              <p role="status">
                <LoaderCircle size={16} className="spin" />
                {t('Connecting your creative workspace…')}
              </p>
            ) : (
              <button
                className="button primary"
                onClick={signedIn ? () => void connect() : onSignIn}
              >
                {t(
                  signedIn
                    ? error
                      ? 'Reconnect'
                      : 'Connect Canvas'
                    : 'Sign in and connect models',
                )}
                <ArrowUpRight size={15} />
              </button>
            )}
            {!native && <small>{t('Open the desktop app to connect Canvas.')}</small>}
          </div>
        )}
      </div>
    </section>
  );
}
