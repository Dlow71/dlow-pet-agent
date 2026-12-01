import { useEffect, useRef, useState } from 'react';
import { invoke, listen } from '../desktop-bridge';
import { Terminal } from '@xterm/xterm';
import { RefreshCw, Terminal as TerminalIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { native } from '../host';
import '@xterm/xterm/css/xterm.css';

type TerminalEvent = { type: 'output'; data: number[] } | { type: 'exited'; success: boolean };
export function TerminalPanel({
  sessionId,
  workspaceName,
  visible,
}: {
  sessionId: string;
  workspaceName: string;
  visible: boolean;
}) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState('Starting terminal…');
  // A terminal stays bound to the project it opened in. Switching chats never reroutes its commands.
  const initial = useRef({ sessionId, workspaceName });
  useEffect(() => {
    if (!native || !container.current) return;
    let disposed = false;
    let id: string | undefined;
    let resizeTimer: ReturnType<typeof setTimeout>;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      lineHeight: 1.4,
      fontFamily: 'Cascadia Mono, SFMono-Regular, Menlo, Consolas, monospace',
      scrollback: 3000,
      theme: {
        background: '#17191d',
        foreground: '#e4e7eb',
        cursor: '#e4e7eb',
        selectionBackground: '#415374',
      },
    });
    term.open(container.current);
    const measure = () => {
      const box = container.current?.getBoundingClientRect();
      if (!box || box.width < 20 || box.height < 20) return;
      const cols = Math.max(10, Math.floor((box.width - 20) / 7.8));
      const rows = Math.max(2, Math.floor((box.height - 10) / 18.2));
      term.resize(cols, rows);
      if (id) void invoke('terminal_resize', { id, cols, rows }).catch(() => {});
    };
    measure();
    const terminalId = crypto.randomUUID();
    let unlisten: (() => void) | undefined;
    const events = listen<TerminalEvent & { id: string }>('terminal-event', ({ payload: event }) => {
      if (disposed || event.id !== terminalId) return;
      if (event.type === 'output') term.write(new Uint8Array(event.data));
      else {
        setStatus('Terminal exited');
        term.write('\r\n\x1b[90m[' + t('Terminal exited') + ']\x1b[0m\r\n');
      }
    }).then(stop => { if (disposed) stop(); else unlisten = stop; });
    setStatus('Starting terminal…');
    void events.then(() => disposed ? undefined : invoke<string>('terminal_open', {
      sessionId: initial.current.sessionId,
      cols: term.cols,
      rows: term.rows,
      terminalId,
    }))
      .then((value) => {
        id = value;
        if (disposed && id) void invoke('terminal_close', { id });
        else {
          setStatus('Connected');
          measure();
          term.focus();
        }
      })
      .catch((error) => {
        if (!disposed) {
          setStatus('Terminal unavailable');
          term.writeln(String(error));
        }
      });
    const input = term.onData((data) => {
      if (id)
        void invoke('terminal_write', { id, data }).catch((error) => {
          if (!disposed) setStatus(String(error));
        });
    });
    const observer = new ResizeObserver(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(measure, 60);
    });
    observer.observe(container.current);
    return () => {
      disposed = true;
      clearTimeout(resizeTimer);
      observer.disconnect();
      input.dispose();
      unlisten?.();
      if (id) void invoke('terminal_close', { id });
      term.dispose();
    };
  }, [generation, t]);
  return (
    <section className="terminal-panel" hidden={!visible} aria-label={t('Terminal')}>
      <div className="terminal-toolbar">
        <TerminalIcon size={13} />
        <span title={initial.current.workspaceName}>{initial.current.workspaceName}</span>
        <small role="status">{t(status)}</small>
        <button
          type="button"
          className="icon-button"
          aria-label={t('Restart terminal')}
          title={t('Restart terminal')}
          onClick={() => {
            initial.current = { sessionId, workspaceName };
            setGeneration((i) => i + 1);
          }}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      {native ? (
        <div className="terminal-surface" ref={container} />
      ) : (
        <div className="terminal-unavailable">{t('Open the desktop app to use the terminal.')}</div>
      )}
    </section>
  );
}
