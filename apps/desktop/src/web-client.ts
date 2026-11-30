import type { DomainEvent } from '@dlow-pet/contracts';

export const webWorkbench = /^\/w\/[a-f0-9]{32}\//.test(location.pathname);
const base = new URL('.', location.href).pathname;
const ready = webWorkbench ? initialize() : Promise.resolve();

async function initialize(): Promise<void> {
  const token = location.hash.slice(1);
  history.replaceState(null, '', location.pathname + location.search);
  const response = token
    ? await fetch(`${base}api/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        credentials: 'same-origin',
      })
    : await fetch(`${base}api/session`, { credentials: 'same-origin' });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? 'Open this workbench from the desktop app.');
}

export async function webInvoke<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  await ready;
  const response = await fetch(`${base}api/invoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ method, args }),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? 'The workbench action failed');
  return value.result as T;
}

export async function webSubscribe(
  onChange: () => void,
  onDomain: (event: DomainEvent) => void,
): Promise<() => void> {
  await ready;
  const source = new EventSource(`${base}api/events`);
  let errors = 0;
  source.addEventListener('resync', onChange);
  source.addEventListener('host-changed', onChange);
  source.addEventListener('domain', (event) => onDomain(JSON.parse((event as MessageEvent).data)));
  source.onopen = () => {
    errors = 0;
    onChange();
  };
  source.onerror = () => {
    if (++errors >= 3) {
      source.close();
      window.dispatchEvent(
        new CustomEvent('app-error', {
          detail: 'Workbench disconnected. Open it from the desktop app again.',
        }),
      );
    }
  };
  const lease = setInterval(() => {
    if (document.visibilityState === 'visible' && document.hasFocus())
      void webInvoke('lease').catch(() => {});
  }, 30000);
  return () => {
    source.close();
    clearInterval(lease);
  };
}
