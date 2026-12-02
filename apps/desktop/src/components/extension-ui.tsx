import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ExtensionUiRequestMessage } from '@dlow-pet/contracts';
import type { Host } from '../use-host';
import './extension-ui.css';

export function ExtensionDialogs({ host }: { host: Host }) {
  const request = host.state?.pendingExtensionUi?.[0];
  const trust = host.state?.projectTrustRequests?.[0];
  const { t } = useTranslation();
  if (trust) return <div className="extension-overlay"><section className="extension-dialog" role="dialog" aria-modal="true" aria-labelledby="trust-title">
    <h2 id="trust-title">{t('Trust this project?')}</h2><p>{trust.root}</p>
    <p>{t('Project extensions can run code with your account permissions. Trust only projects you know.')}</p>
    <ul>{trust.resources.map(path => <li key={path}><code>{path}</code></li>)}</ul>
    <div className="extension-actions"><button autoFocus className="button" onClick={() => void host.act('resolve_project_trust', { id: trust.id, trusted: false }).catch(() => {})}>{t('Do not trust')}</button>
      <button className="button primary" onClick={() => void host.act('resolve_project_trust', { id: trust.id, trusted: true }).catch(() => {})}>{t('Trust project')}</button></div>
  </section></div>;
  return request ? <ExtensionDialog key={request.id} host={host} request={request} /> : null;
}
function ExtensionDialog({ host, request }: { host: Host; request: ExtensionUiRequestMessage }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(request.prefill ?? request.options?.[0] ?? '');
  const [remaining, setRemaining] = useState<number>();
  const [saving, setSaving] = useState(false);
  const element = useRef<HTMLElement>(null);
  const resolve = async (cancelled = false) => {
    if (saving) return;
    setSaving(true);
    try { await host.act('resolve_extension_ui', { id: request.id, cancelled, value, confirmed: !cancelled }); }
    catch { setSaving(false); }
  };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    element.current?.querySelector<HTMLElement>('input,textarea,select,button')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); void resolve(true); }
      if (e.key === 'Tab') {
        const nodes = [...element.current!.querySelectorAll<HTMLElement>('input,textarea,select,button')];
        if (e.shiftKey && document.activeElement === nodes[0]) { e.preventDefault(); nodes.at(-1)?.focus(); }
        else if (!e.shiftKey && document.activeElement === nodes.at(-1)) { e.preventDefault(); nodes[0]?.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, [request.id]);
  useEffect(() => {
    if (!request.timeout) return;
    const update = () => setRemaining(Math.max(0, Math.ceil(((request.createdAt ?? Date.now()) + request.timeout! - Date.now()) / 1000)));
    update(); const timer = setInterval(update, 250); return () => clearInterval(timer);
  }, [request.id]);
  return <div className="extension-overlay"><section ref={element} className="extension-dialog" role="dialog" aria-modal="true" aria-labelledby="extension-title">
    <h2 id="extension-title">{request.title}</h2>{request.message && <p>{request.message}</p>}
    <form onSubmit={e => { e.preventDefault(); void resolve(); }}>
      {request.method === 'select' && <select aria-label={request.title} size={Math.min(8, Math.max(2, request.options?.length ?? 2))} value={value} onChange={e => setValue(e.target.value)}>{request.options?.map(option => <option key={option}>{option}</option>)}</select>}
      {request.method === 'input' && <input aria-label={request.title} placeholder={request.placeholder} maxLength={16000} value={value} onChange={e => setValue(e.target.value)} />}
      {request.method === 'editor' && <textarea aria-label={request.title} rows={10} maxLength={16000} value={value} onChange={e => setValue(e.target.value)} />}
      {remaining !== undefined && <p role="timer">{t('Closes in {{seconds}} seconds', { seconds: remaining })}</p>}
      <div className="extension-actions"><button type="button" className="button" disabled={saving} onClick={() => void resolve(true)}>{t('Cancel')}</button><button type="submit" className="button primary" disabled={saving}>{t('Confirm')}</button></div>
    </form>
  </section></div>;
}
export function ExtensionWidgets({ host, placement }: { host: Host; placement: 'aboveEditor' | 'belowEditor' }) {
  const ui = host.state?.extensionUi;
  if (ui?.sessionId && ui.sessionId !== host.state?.activeSessionId) return null;
  return <div className={`extension-widgets ${placement}`}>{Object.entries(ui?.widgets ?? {}).filter(([, widget]) => widget.placement === placement).map(([key, widget]) => <section key={key} className="extension-widget" aria-label={key}>{widget.lines.map((line, i) => <div key={i}>{line}</div>)}</section>)}</div>;
}
export function ExtensionStatusBar({ host }: { host: Host }) {
  const { t } = useTranslation(); const ui = host.state?.extensionUi;
  if (ui?.sessionId && ui.sessionId !== host.state?.activeSessionId) return null;
  return <div className="extension-status" role="status">{Object.entries(ui?.statuses ?? {}).map(([key, text]) => <span key={key}>{text}</span>)}
    {!!ui?.queue?.steering.length && <span>{t('Steering')}: {ui.queue.steering.join(' · ')}</span>}
    {!!ui?.queue?.followUp.length && <span>{t('Follow-up queue')}: {ui.queue.followUp.join(' · ')}</span>}</div>;
}
export function ExtensionToasts({ host }: { host: Host }) {
  const { t } = useTranslation();
  const notifications = host.state?.extensionUi?.notifications ?? [];
  useEffect(() => {
    const timers = notifications.map(n => setTimeout(() => void host.act('dismiss_extension_notification', { id: n.id }).catch(() => {}), Math.max(1, n.createdAt + 10000 - Date.now())));
    return () => timers.forEach(clearTimeout);
  }, [notifications.map(n => n.id).join(',')]);
  return <div className="extension-toasts" aria-live="polite">{notifications.map(n => <div key={n.id} className={`extension-toast ${n.notifyType}`}><p>{n.message}</p><button aria-label={t('Dismiss')} onClick={() => void host.act('dismiss_extension_notification', { id: n.id }).catch(() => {})}>×</button></div>)}</div>;
}
