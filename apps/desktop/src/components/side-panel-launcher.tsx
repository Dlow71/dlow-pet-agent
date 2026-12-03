import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Globe, MessageCircle, PanelRight, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { command } from '../host';

export type SidePanelKind = 'start' | 'terminal' | 'browser' | 'chat';
export const sidePanelTools = [
  { kind: 'start', label: 'New tab', icon: Globe },
  { kind: 'terminal', label: 'Terminal', icon: Terminal },
  { kind: 'browser', label: 'Browser', icon: Globe },
  { kind: 'chat', label: 'Side chat', icon: MessageCircle },
] as const;

export function SidePanelLauncher({ onNew, active = false }: { onNew: () => void; active?: boolean }) {
  const { t } = useTranslation();
  const latest = useRef(onNew); latest.current = onNew;
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const shortcut = isMac ? '⌘⇧B' : 'Ctrl+Shift+B';
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'b'
        && !event.altKey && !document.querySelector('dialog[open]')) {
        event.preventDefault(); latest.current();
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, []);
  return <button type="button" className={`icon-button side-panel-launcher ${active ? 'active' : ''}`} aria-expanded={active}
    aria-label={t('Open side tools')} title={`${t('Open side tools')} · ${shortcut}`}
    aria-keyshortcuts={isMac ? 'Meta+Shift+B' : 'Control+Shift+B'} onClick={onNew}
  ><PanelRight size={18} strokeWidth={1.65} /></button>;
}

export function NewSideTab({ sessionId, visible, onTool, onBrowserOpened }: {
  sessionId: string;
  visible: boolean;
  onTool: (kind: SidePanelKind) => void;
  onBrowserOpened: () => void;
}) {
  const { t } = useTranslation();
  const [address, setAddress] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (visible) input.current?.focus(); }, [visible]);
  const open = async (href: string) => {
    if (!href.trim() || pending) return;
    setPending(true); setError('');
    try {
      const result = await command<{ kind: string }>('open_chat_link', { sessionId, href: href.trim(), replace: false });
      if (result.kind === 'browser') onBrowserOpened();
    } catch (error) { setError(String(error).replace(/^Error: /, '')); }
    finally { setPending(false); }
  };
  return <section className="new-side-tab" aria-label={t('New tab')} hidden={!visible}>
    <form className="new-side-address" onSubmit={event => { event.preventDefault(); void open(address); }}>
      <Globe size={16} />
      <input ref={input} aria-label={t('Website or document address')} placeholder={t('Search or enter address')}
        value={address} onChange={event => setAddress(event.target.value)} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
      <button type="submit" className="icon-button" aria-label={t('Go to address')} disabled={pending || !address.trim()}><ArrowUpRight size={16} /></button>
    </form>
    {error && <p role="alert" className="browser-error">{t(error)}</p>}
    <div className="new-side-content">
      <h2>{t('Tools')}</h2>
      <div className="new-side-tools">
        <button onClick={() => onTool('terminal')}><Terminal size={18} /><span><strong>{t('Terminal')}</strong><small>{t('Run commands in this workspace')}</small></span></button>
        <button onClick={() => onTool('chat')}><MessageCircle size={18} /><span><strong>{t('Side chat')}</strong><small>{t('Current context, separate conversation')}</small></span></button>
      </div>
      <h2>{t('Quick access')}</h2>
      <button className="new-side-shortcut" disabled={pending} onClick={() => void open('https://www.dlowapi.me')}>
        <span><Globe size={25} strokeWidth={1.3} /></span><strong>DLOWAPI</strong><small>dlowapi.me</small>
      </button>
    </div>
  </section>;
}
