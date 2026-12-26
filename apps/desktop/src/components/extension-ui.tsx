import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ExtensionUiRequestMessage } from '@dlow-pet/contracts';
import { command } from '../host';
import type { Host } from '../use-host';
import './extension-ui.css';

export function ExtensionDialogs({ host }: { host: Host }) {
  const request = host.state?.pendingExtensionUi?.[0];
  const trust = host.state?.projectTrustRequests?.[0];
  const { t } = useTranslation();
  return (
    <>
      {request && (
        <ExtensionDialog key={request.id} host={host} request={request} paused={!!trust} />
      )}
      {trust && (
        <RequestDialog
          key={trust.id}
          title={t('Trust this project?')}
          trust
          resolve={(trusted) => host.act('resolve_project_trust', { id: trust.id, trusted })}
        >
          <p>{trust.root}</p>
          <p>{t('Project extensions can run code with your account permissions. Trust only projects you know.')}</p>
          <ul>{trust.resources.map((path) => <li key={path}><code>{path}</code></li>)}</ul>
        </RequestDialog>
      )}
    </>
  );
}

function RequestDialog({
  title,
  trust = false,
  resolve,
  children,
}: {
  title: string;
  trust?: boolean;
  resolve: (approved: boolean) => Promise<unknown>;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const titleId = trust ? 'trust-title' : 'extension-title';

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const body = element.querySelector<HTMLElement>('.extension-body')!;
    if (body.scrollHeight > body.clientHeight) {
      body.scrollTop = 0;
      body.focus({ preventScroll: true });
    } else {
      element.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
    }
    return () => element.close();
  }, []);

  const respond = async (approved: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await resolve(approved);
    } catch (reason) {
      pending.current = false;
      setSaving(false);
      setError(String(reason));
    }
  };

  return (
    <dialog
      ref={dialog}
      className="extension-dialog"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        if (event.repeat || event.nativeEvent.isComposing) event.preventDefault();
      }}
      onCancel={(event) => {
        event.preventDefault();
        // Trust decisions always require an explicit choice.
        if (!trust) void respond(false);
      }}
    >
      <form onSubmit={(event) => { event.preventDefault(); void respond(true); }}>
        <div className="extension-body" tabIndex={-1} inert={saving}>
          <h2 id={titleId}>{title}</h2>
          {children}
        </div>
        {error && <p className="extension-error" role="alert">{t(error)}</p>}
        <div className="extension-actions">
          <button type="button" className="button" disabled={saving} onClick={() => void respond(false)}>
            {t(trust ? 'Do not trust' : 'Cancel')}
          </button>
          <button type="submit" className="button primary" disabled={saving}>
            {t(trust ? 'Trust project' : 'Confirm')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function ExtensionDialog({
  host,
  request,
  paused,
}: {
  host: Host;
  request: ExtensionUiRequestMessage;
  paused: boolean;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(request.prefill ?? request.options?.[0] ?? '');
  const [remaining, setRemaining] = useState<number>();
  useEffect(() => {
    if (!request.timeout) return;
    const deadline = (request.createdAt ?? Date.now()) + request.timeout;
    const update = () => setRemaining(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [request.createdAt, request.timeout]);

  // A trust request can interrupt an editor. Keep its draft until the host removes that request.
  if (paused) return null;
  return (
    <RequestDialog
      title={request.title}
      resolve={(confirmed) => host.act('resolve_extension_ui', {
        id: request.id,
        cancelled: !confirmed,
        confirmed,
        ...(confirmed ? { value } : {}),
      })}
    >
      {request.message && <p>{request.message}</p>}
      {request.method === 'select' && (
        <select
          aria-label={request.title}
          size={Math.min(8, Math.max(2, request.options?.length ?? 2))}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        >
          {request.options?.map((option) => <option key={option}>{option}</option>)}
        </select>
      )}
      {request.method === 'input' && (
        <input aria-label={request.title} placeholder={request.placeholder} maxLength={16000}
          value={value} onChange={(event) => setValue(event.target.value)} />
      )}
      {request.method === 'editor' && (
        <textarea aria-label={request.title} rows={10} maxLength={16000}
          value={value} onChange={(event) => setValue(event.target.value)} />
      )}
      {remaining !== undefined && <p role="timer">{t('Closes in {{seconds}} seconds', { seconds: remaining })}</p>}
    </RequestDialog>
  );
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
  const dismissing = useRef(new Set<string>());
  const dismiss = async (items: typeof notifications) => {
    const pending = items.filter(({ id }) => !dismissing.current.has(id));
    if (!pending.length) return;
    // A burst should refresh the snapshot once and leave any unrelated host error intact.
    await Promise.all(pending.map(async ({ id }) => {
      dismissing.current.add(id);
      try {
        await command('dismiss_extension_notification', { id });
      } catch (reason) {
        dismissing.current.delete(id);
        host.setError(String(reason));
      }
    }));
    await host.refresh();
  };
  useEffect(() => {
    const ids = new Set(notifications.map((item) => item.id));
    for (const id of dismissing.current) {
      if (!ids.has(id)) dismissing.current.delete(id);
    }
    if (!notifications.length) return;
    const expiresAt = Math.min(...notifications.map((item) => item.createdAt)) + 10000;
    const timer = setTimeout(() => {
      const cutoff = Date.now() - 10000;
      void dismiss(notifications.filter((item) => item.createdAt <= cutoff));
    }, Math.max(1, expiresAt - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [notifications.map((item) => item.id).join(',')]);

  // One visible entry per repeated message, retaining the host's individual expiry times.
  const groups = new Map<string, typeof notifications>();
  for (const item of [...notifications].reverse()) {
    const key = JSON.stringify([item.notifyType, item.message]);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return (
    <div className="extension-toasts" aria-live="polite">
      {[...groups.values()].map((group) => (
        <div key={group[0].id} className={`extension-toast ${group[0].notifyType}`}>
          <p>{group[0].message}{group.length > 1 && <strong> ×{group.length}</strong>}</p>
          <button className="icon-button" aria-label={t('Dismiss')}
            onClick={() => void dismiss(group)}>×</button>
        </div>
      ))}
    </div>
  );
}
