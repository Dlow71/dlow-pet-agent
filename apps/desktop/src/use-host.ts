import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChatMessage,
  ContextUsage,
  DomainEvent,
  HostSnapshot,
  PetState,
} from '@dlow-pet/contracts';
import { command, snapshot, subscribe } from './host';
import i18n from './i18n';

function newerUsage(current?: ContextUsage | null, incoming?: ContextUsage | null) {
  if (!current) return incoming;
  if (!incoming) return current;
  return current.updatedAt > incoming.updatedAt ||
    (current.updatedAt === incoming.updatedAt && current.revision > incoming.revision)
    ? current
    : incoming;
}

// Full snapshots are also sent for unrelated changes (settings, reminders, etc.).
// Match by ID once. Leave tool metadata authoritative and keep longer deltas in flight.
function reconcileMessages(previous: ChatMessage[] | undefined, incoming: ChatMessage[]) {
  if (!previous?.length) return incoming;
  const byId = new Map(previous.map((message) => [message.id, message]));
  const messages = incoming.map((message) => {
    const old = byId.get(message.id);
    if (!old) return message;
    if (message.status === 'streaming' && old.text.length > message.text.length) return old;
    if (
      !message.tool &&
      !old.tool &&
      old.text === message.text &&
      old.status === message.status &&
      old.createdAt === message.createdAt &&
      old.role === message.role &&
      old.entryId === message.entryId
    )
      return old;
    return message;
  });
  return messages.length === previous.length &&
    messages.every((message, i) => message === previous[i])
    ? previous
    : messages;
}

export function useHost() {
  const [state, setState] = useState<HostSnapshot>();
  const [error, setError] = useState('');
  const [activity, setActivity] = useState<PetState>('idle');
  const [contextNotice, setContextNotice] = useState<{ sessionId?: string }>();
  const [tool, setTool] = useState<{
    sessionId?: string;
    callId: string;
    name: string;
    input: Record<string, unknown>;
    output: string;
  }>();
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const refreshSequence = useRef(0);
  const refresh = useCallback(async () => {
    // An explicit refresh after an action subsumes the host notification already queued.
    clearTimeout(refreshTimer.current);
    const request = ++refreshSequence.current;
    try {
      const next = await snapshot();
      if (request !== refreshSequence.current) return;
      setState((previous) => {
        const sessions = new Map(previous?.sessions.map((session) => [session.id, session]));
        return {
          ...next,
          sessions: next.sessions.map((session) => {
            const old = sessions.get(session.id);
            return {
              ...session,
              contextUsage: newerUsage(old?.contextUsage, session.contextUsage),
              messages: reconcileMessages(old?.messages, session.messages),
            };
          }),
        };
      });
      if (i18n.language !== next.settings.language)
        void i18n.changeLanguage(next.settings.language);
    } catch (error) {
      if (request === refreshSequence.current) setError(String(error));
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    const domain = (event: DomainEvent) => {
      if (event.type === 'run.started') {
        setActivity('thinking');
        setTool(undefined);
        setContextNotice(undefined);
      }
      if (event.type === 'tool.started') {
        setActivity('working');
        setTool({
          sessionId: event.sessionId,
          callId: String(event.payload.toolCallId),
          name: String(event.payload.toolName),
          input: (event.payload.input ?? {}) as Record<string, unknown>,
          output: '',
        });
      }
      if (event.type === 'tool.progress')
        setTool((previous) =>
          previous &&
          previous.callId === event.payload.toolCallId &&
          previous.sessionId === event.sessionId
            ? { ...previous, output: String(event.payload.output ?? '') }
            : previous,
        );
      if (event.type === 'tool.completed' || event.type === 'tool.failed') setActivity('thinking');
      if (event.type === 'run.completed') setActivity(event.payload.browserOutcome === 'unconfirmed' ? 'idle' : 'happy');
      if (event.type === 'run.failed') setActivity('error');
      if (event.type === 'run.cancelled') setActivity('idle');
      if (event.type === 'context.failed')
        setError(`Context compaction failed: ${String(event.payload.error)}`);
      if (event.type === 'context.compacted') setContextNotice({ sessionId: event.sessionId });
      if (event.type === 'skill.activated' && event.sessionId && event.payload.skill) {
        const skill = event.payload.skill as { id: string; name: string; hash: string };
        setState((previous) =>
          previous
            ? {
                ...previous,
                sessions: previous.sessions.map((session) =>
                  session.id === event.sessionId
                    ? {
                        ...session,
                        usedSkills: [
                          ...(session.usedSkills ?? []).filter((item) => item.id !== skill.id),
                          skill,
                        ],
                      }
                    : session,
                ),
              }
            : previous,
        );
      }
      if (event.type === 'context.updated' && event.sessionId && event.payload.usage) {
        const usage = event.payload.usage as unknown as ContextUsage;
        setState((previous) =>
          previous
            ? {
                ...previous,
                sessions: previous.sessions.map((session) =>
                  session.id === event.sessionId
                    ? { ...session, contextUsage: newerUsage(session.contextUsage, usage) }
                    : session,
                ),
              }
            : previous,
        );
      }
      if (event.type.startsWith('message.'))
        setState((previous) => {
          if (!previous) return previous;
          return {
            ...previous,
            sessions: previous.sessions.map((session) => {
              if (session.id !== event.sessionId) return session;
              if (event.type === 'message.delta')
                return {
                  ...session,
                  messages: session.messages.map((message) => {
                    if (message.id !== event.payload.messageId || message.status !== 'streaming') return message;
                    // A snapshot can already contain this chunk when IPC is delayed.
                    const delta = String(event.payload.delta);
                    const offset = event.payload.offset;
                    const overlap = typeof offset === 'number' ? message.text.length - offset : 0;
                    if (overlap < 0 || overlap >= delta.length) return message;
                    return { ...message, text: message.text + delta.slice(overlap) };
                  }),
                };
              const message = event.payload.message as unknown as ChatMessage;
              if (!message) return session;
              const exists = session.messages.some((item) => item.id === message.id);
              return {
                ...session,
                messages: exists
                  ? session.messages.map((item) => (item.id === message.id ? message : item))
                  : [...session.messages, message],
              };
            }),
          };
        });
    };
    const changed = () => {
      clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => {
        if (!disposed) void refresh();
      }, 45);
    };
    void subscribe(changed, domain)
      .then((fn) => {
        if (disposed) fn();
        else unsubscribe = fn;
      })
      .catch((error) => setError(String(error)));
    void refresh();
    const onError = (event: Event) => setError((event as CustomEvent<string>).detail);
    window.addEventListener('app-error', onError);
    window.addEventListener('focus', changed);
    return () => {
      disposed = true;
      refreshSequence.current++;
      unsubscribe?.();
      clearTimeout(refreshTimer.current);
      window.removeEventListener('app-error', onError);
      window.removeEventListener('focus', changed);
    };
  }, [refresh]);

  const act = useCallback(
    async <T>(name: string, args?: Record<string, unknown>): Promise<T | undefined> => {
      setError('');
      try {
        const result = await command<T>(name, args);
        // Directory listings, diffs and file reads do not change the host snapshot.
        if (name !== 'workspace_action' || args?.action === 'workspace_save') await refresh();
        return result;
      } catch (error) {
        setError(String(error));
        throw error;
      }
    },
    [refresh],
  );

  return { state, error, setError, activity, tool, contextNotice, act, refresh };
}

export type Host = ReturnType<typeof useHost>;
