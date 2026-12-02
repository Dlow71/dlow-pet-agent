import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, ImagePlus, LoaderCircle, RefreshCw } from 'lucide-react';
import { command, native } from '../host';
import type { Host } from '../use-host';

type CanvasState = {
  connected: boolean;
  origin: string | null;
  userId: number | null;
  path?: string;
};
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
  const [connected, setConnected] = useState(false);
  const [pending, setPending] = useState(false);
  const [path, setPath] = useState('/image');
  const [error, setError] = useState('');
  const surface = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const signedIn = host.state?.account.status === 'signed_in';
  useEffect(() => {
    setConnected(false);
  }, [host.state?.account.user?.id, signedIn]);
  const connect = useCallback(async () => {
    if (!native || busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      const state = await host.act<CanvasState>('account_open_canvas', {
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
      });
      if (mounted.current) {
        setConnected(state?.connected === true);
        setPath(state?.path ?? '/image');
      }
    } catch (error) {
      if (mounted.current) {
        const previous = await command<CanvasState>('canvas_state').catch(() => null);
        setConnected(previous?.connected === true);
        setError(String(error).replace(/^Error: /, ''));
      }
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }, [host.act]);
  useEffect(() => {
    if (!native || !visible || !signedIn) return;
    let disposed = false;
    void command<CanvasState>('canvas_state')
      .then((state) => {
        if (!disposed) {
          if (state.connected) setConnected(true);
          else void connect();
        }
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [visible, signedIn, connect]);
  useEffect(() => {
    if (!native || !visible || !connected) return;
    let disposed = false;
    const update = () =>
      command<CanvasState>('canvas_state')
        .then((state) => {
          if (!disposed) setPath(state.path ?? '/image');
        })
        .catch(() => {});
    void update();
    const timer = setInterval(() => void update(), 1000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [visible, connected]);
  const navigate = async (next: string) => {
    setPending(true);
    setError('');
    try {
      const state = await command<CanvasState>('canvas_navigate', { path: next });
      setPath(state.path ?? next);
    } catch (error) {
      setError(String(error).replace(/^Error: /, ''));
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
        {signedIn && (
          <button className="button" disabled={pending} onClick={() => void connect()}>
            <RefreshCw size={14} />
            {t('Reconnect')}
          </button>
        )}
      </div>
      {error && (
        <p className="canvas-connection-error" role="alert">
          {t(error)}
        </p>
      )}
      <div className="canvas-workspace-surface" ref={surface} aria-label={t('Canvas workspace')}>
        {!connected && (
          <div className="canvas-workspace-empty">
            <ImagePlus size={36} strokeWidth={1.3} />
            <h1>{t('Make room for your ideas.')}</h1>
            <p>{t('Images, video and canvas tools, connected to your DLOWAPI account.')}</p>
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
                {t(signedIn ? 'Connect Canvas' : 'Sign in and connect models')}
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
