import { invoke, isDesktop, listen } from './desktop-bridge';
import { resolveModelRules } from '../../../packages/contracts/src/model-rules';
import type { DomainEvent, HostSnapshot, Reminder, Settings } from '@dlow-pet/contracts';
import { webWorkbench, webInvoke, webSubscribe } from './web-client';
export { webWorkbench } from './web-client';

export const native = isDesktop();
const PREVIEW_KEY = 'dlow-pet-offline-preview-v1';

function initialPreview(): HostSnapshot {
  const now = Date.now();
  const id = crypto.randomUUID();
  return {
    settings: {
      accessMode: 'default',
      provider: { baseUrl: 'https://www.dlowapi.me/v1', model: 'gpt-6.1-sol', hasApiKey: false },
      petSize: 160,
      reducedMotion: false,
      language: 'zh',
      activeSkin: 'dlow.white-bear',
      capabilities: { office: true, browser: true, computer: false, local: true },
    },
    workspaces: [],
    reminders: [],
    sessions: [{ id, isDraft: true, title: '', createdAt: now, updatedAt: now, messages: [] }],
    activeSessionId: id,
    runtime: { state: 'stopped' },
    run: null,
    assets: [],
    approvals: [],
    account: {
      status: 'signed_out',
      baseUrl: 'https://www.dlowapi.me',
      display: { kind: 'QUOTA', quotaPerUnit: null, symbol: '', rate: 1 },
      subscriptions: [],
    },
  };
}

function preview(): HostSnapshot {
  try {
    const stored = localStorage.getItem(PREVIEW_KEY);
    if (stored) {
      const value = JSON.parse(stored) as HostSnapshot;
      value.assets ??= [];
      value.workspaces ??= [];
      value.approvals ??= [];
      value.settings.capabilities ??= { office: true, browser: true };
      value.settings.capabilities.computer ??= false;
      value.account ??= initialPreview().account;
      return value;
    }
  } catch {
    /* A cleared browser store starts a new offline preview. */
  }
  const value = initialPreview();
  localStorage.setItem(PREVIEW_KEY, JSON.stringify(value));
  return value;
}

function savePreview(value: HostSnapshot): void {
  localStorage.setItem(PREVIEW_KEY, JSON.stringify(value));
  window.dispatchEvent(new Event('preview-changed'));
}

export async function snapshot(): Promise<HostSnapshot> {
  return native ? invoke('get_snapshot') : webWorkbench ? webInvoke('get_snapshot') : preview();
}

export async function command<T = void>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (native) return invoke<T>(name, args);
  if (webWorkbench) return webInvoke<T>(name, args);
  const state = preview();
  let result: unknown;
  switch (name) {
    case 'resolve_model_config': {
      const { optionMaps: _, ...resolution } = resolveModelRules(args as any);
      return resolution as T;
    }
    case 'set_access_mode': {
      if (!['default', 'full'].includes(String(args.mode))) throw new Error('Unsupported access mode');
      if (['running', 'starting'].includes(state.run?.status ?? '')) throw new Error('Wait for the current task before changing access mode');
      state.settings.accessMode = args.mode as Settings['accessMode'];
      break;
    }
    case 'create_reminder': {
      const title = String(args.title).trim();
      const dueAt = Number(args.dueAt);
      if (!title || title.length > 200 || !Number.isFinite(dueAt) || dueAt <= Date.now())
        throw new Error('Choose a title and a future reminder time');
      const reminder: Reminder = {
        id: String(args.operationId),
        title,
        dueAt,
        status: 'pending',
        revision: 1,
        createdAt: Date.now(),
      };
      const existing = state.reminders.find((item) => item.id === reminder.id);
      if (!existing) state.reminders.push(reminder);
      result = existing ?? reminder;
      break;
    }
    case 'update_reminder': {
      const reminder = state.reminders.find((item) => item.id === args.id);
      if (!reminder || reminder.revision !== args.revision)
        throw new Error('Reminder changed; refresh and try again');
      reminder.status =
        args.action === 'snooze'
          ? 'pending'
          : args.action === 'complete'
            ? 'completed'
            : 'cancelled';
      if (args.action === 'snooze') reminder.dueAt = Date.now() + 600_000;
      reminder.revision++;
      break;
    }
    case 'save_settings': {
      if (args.apiKey || (args.apiKeys && Object.values(args.apiKeys).some(Boolean))) throw new Error('Use the desktop app to save credentials securely');
      state.settings = {
        ...(args.settings as Settings),
        provider: { ...(args.settings as Settings).provider, hasApiKey: false },
      };
      break;
    }
    case 'create_session': {
      const existing = state.sessions.find(s => s.isDraft && (s.workspace?.id ?? null) === (args.workspaceId ?? null));
      if (existing) { state.activeSessionId = existing.id; result = existing.id; break; }
      const id = crypto.randomUUID();
      state.sessions.unshift({
        id, isDraft: true,
        title: '',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
        workspace: state.workspaces.find((item) => item.id === args.workspaceId) ?? null,
      });
      state.activeSessionId = id;
      result = id;
      break;
    }
    case 'delete_session': {
      state.sessions = state.sessions.filter(s => s.id !== args.id);
      state.archivedSessions = state.archivedSessions?.filter(s => s.id !== args.id);
      if (state.activeSessionId === args.id) {
        if (!state.sessions.length) state.sessions.push({id:crypto.randomUUID(),isDraft:true,title:'',messages:[],createdAt:Date.now(),updatedAt:Date.now()});
        state.activeSessionId = state.sessions[0].id;
      }
      break;
    }
    case 'remove_workspace': {
      state.workspaces = state.workspaces.filter(w => w.id !== args.id);
      state.sessions.forEach(s => { if (s.workspace?.id === args.id) s.workspace = null; });
      break;
    }
    case 'select_workspace': {
      const session = state.sessions.find((item) => item.id === args.sessionId);
      if (!session) throw new Error('Conversation does not exist');
      session.workspace = state.workspaces.find((item) => item.id === args.workspaceId) ?? null;
      break;
    }
    case 'select_session':
      state.activeSessionId = String(args.id);
      break;
    case 'open_window':
      window.open(`/?view=${args.kind}`, '_blank', 'noopener');
      return undefined as T;
    case 'stop_runtime':
      break;
    default:
      throw new Error('This action requires the desktop application');
  }
  savePreview(state);
  return result as T;
}

export async function subscribe(
  onChange: () => void,
  onDomain: (event: DomainEvent) => void,
): Promise<() => void> {
  if (webWorkbench) return webSubscribe(onChange, onDomain);
  if (native) {
    const unlisten = await Promise.all([
      listen('host-changed', onChange),
      listen<DomainEvent>('domain-event', (event) => onDomain(event.payload)),
      listen('quit-blocked', () =>
        window.dispatchEvent(
          new CustomEvent('app-error', { detail: 'Stop the current task before quitting' }),
        ),
      ),
    ]);
    return () => unlisten.forEach((fn) => fn());
  }
  window.addEventListener('preview-changed', onChange);
  window.addEventListener('storage', onChange);
  const timer = window.setInterval(() => {
    const value = preview();
    let changed = false;
    for (const reminder of value.reminders) {
      if (reminder.status === 'pending' && reminder.dueAt <= Date.now()) {
        reminder.status = 'due';
        changed = true;
      }
    }
    if (changed) savePreview(value);
  }, 1000);
  return () => {
    window.removeEventListener('preview-changed', onChange);
    window.removeEventListener('storage', onChange);
    clearInterval(timer);
  };
}
