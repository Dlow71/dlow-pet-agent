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
    let sentCols = 0, sentRows = 0;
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
      if (disposed || !term.element || !container.current) return;
      const box = container.current.getBoundingClientRect();
      if (box.width < 20 || box.height < 20) return;
      // Use the rendered glyph grid. A fixed estimate clips the last line on
      // displays with a different scale factor or a fallback monospace font.
      const grid = term.element.querySelector('.xterm-screen')?.getBoundingClientRect();
      const cellWidth = grid?.width ? grid.width / term.cols : 7.8;
      const cellHeight = grid?.height ? grid.height / term.rows : 18.2;
      const style = getComputedStyle(container.current);
      const width = box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const height = box.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      const cols = Math.min(1000, Math.max(2, Math.floor((width - 14) / cellWidth)));
      const rows = Math.min(500, Math.max(2, Math.floor(height / cellHeight)));
      if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows);
      if (!id || (sentCols === cols && sentRows === rows)) return;
      sentCols = cols;
      sentRows = rows;
      void invoke('terminal_resize', { id, cols, rows }).catch(() => {});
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
    const observer = new ResizeObserver(measure);
    observer.observe(container.current);
    return () => {
      disposed = true;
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
