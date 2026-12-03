import type { ExtensionAPI, InlineExtension } from '@earendil-works/pi-coding-agent';
import { createHash } from 'node:crypto';

const REJECTED_CACHE_FIELDS = ['prompt_cache_key', 'prompt_cache_retention', 'prompt_cache_options'] as const;
type CacheField = (typeof REJECTED_CACHE_FIELDS)[number];

/** Shared per-process memory of endpoints that explicitly rejected a cache field with HTTP 400. */
const rejectedFieldsByEndpoint = new Map<string, Set<CacheField>>();

export function clampCacheKey(sessionId: string): string {
  if (sessionId.length <= 64) return sessionId;
  return `sha256:${createHash('sha256').update(sessionId).digest('hex').slice(0, 56)}`;
}

export interface CacheTelemetryState {
  endpointKey: string;
  requests: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  lastInputTokens: number;
  lastCacheReadTokens: number;
  lastCacheWriteTokens: number;
  prefixChanges: number;
  lastPrefixHash?: string;
  lastPromptCacheKey?: string;
}

function hashPrefix(payload: Record<string, unknown>): string | undefined {
  const parts: unknown[] = [];
  if (typeof payload.instructions === 'string') parts.push(['instructions', payload.instructions]);
  if (Array.isArray(payload.messages)) {
    const first = payload.messages[0] as Record<string, unknown> | undefined;
    if (first && (first.role === 'system' || first.role === 'developer')) parts.push(['system', first.content]);
  } else if (Array.isArray(payload.input)) {
    const first = payload.input[0] as Record<string, unknown> | undefined;
    if (first && (first.role === 'system' || first.role === 'developer')) parts.push(['developer', first.content]);
  }
  if (Array.isArray(payload.tools) && payload.tools.length) parts.push(['tools', payload.tools]);
  if (!parts.length) return undefined;
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

function isOpenAILikePayload(payload: Record<string, unknown>): boolean {
  // Anthropic payloads use `system` + `max_tokens` + `messages` without OpenAI `stream_options` / `input`.
  if ('anthropic_version' in payload || typeof payload.system === 'string' || Array.isArray(payload.system)) {
    return false;
  }
  return Array.isArray(payload.messages) || Array.isArray(payload.input);
}

function detectRejectedField(errorMessage: string): CacheField | undefined {
  const lower = errorMessage.toLowerCase();
  if (!/(?:unknown|unsupported|unrecognized|invalid|extra|unexpected|not allowed|forbidden)/i.test(lower)) {
    return undefined;
  }
  return REJECTED_CACHE_FIELDS.find(field => lower.includes(field));
}

export function createDlowCacheExtension(state: CacheTelemetryState): InlineExtension {
  return {
    name: 'dlow-cache',
    factory(pi: ExtensionAPI) {
      pi.on('before_provider_request', (event, ctx) => {
        if (!event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) return;
        const payload = event.payload as Record<string, unknown>;
        if (!isOpenAILikePayload(payload)) return;

        // Extensions can select another registered provider/model during a run.
        // Scope degradation to the actual request instead of the initial chat selection.
        if (ctx.model) state.endpointKey = `${ctx.model.api}|${ctx.model.baseUrl}|${String(payload.model ?? ctx.model.id)}`;

        const rejected = rejectedFieldsByEndpoint.get(state.endpointKey);
        let mutated = false;
        const next: Record<string, unknown> = { ...payload };

        if (rejected?.size) {
          for (const field of rejected) {
            if (field in next && next[field] !== undefined) {
              delete next[field];
              mutated = true;
            }
          }
        }

        // Pi owns key generation and cacheRetention='none'. Re-inserting an absent key
        // would override disabled caching and the selected provider's compatibility.
        state.lastPromptCacheKey = undefined;
        if (typeof next.prompt_cache_key === 'string') {
          const key = clampCacheKey(next.prompt_cache_key);
          if (key !== next.prompt_cache_key) { next.prompt_cache_key = key; mutated = true; }
          state.lastPromptCacheKey = key;
        }

        const prefixHash = hashPrefix(next);
        if (prefixHash) {
          if (state.lastPrefixHash && state.lastPrefixHash !== prefixHash) {
            state.prefixChanges++;
          }
          state.lastPrefixHash = prefixHash;
        }

        return mutated ? next : undefined;
      });

      pi.on('message_end', event => {
        const message = event.message as any;
        if (!message || message.role !== 'assistant') return;
        if (message.stopReason === 'error' && typeof message.errorMessage === 'string') {
          const rejected = detectRejectedField(message.errorMessage);
          if (rejected) {
            let set = rejectedFieldsByEndpoint.get(state.endpointKey);
            if (!set) {
              set = new Set();
              rejectedFieldsByEndpoint.set(state.endpointKey, set);
            }
            set.add(rejected);
          }
          return;
        }
        if (message.stopReason === 'aborted') return;
        const usage = message.usage;
        if (!usage || typeof usage !== 'object') return;
        const input = Number(usage.input) || 0;
        const cacheRead = Number(usage.cacheRead) || 0;
        const cacheWrite = Number(usage.cacheWrite) || 0;
        const totalInput = input + cacheRead + cacheWrite;
        if (totalInput <= 0) return;

        state.requests++;
        state.lastInputTokens = totalInput;
        state.lastCacheReadTokens = cacheRead;
        state.lastCacheWriteTokens = cacheWrite;
        state.totalInputTokens += totalInput;
        state.totalCacheReadTokens += cacheRead;
        state.totalCacheWriteTokens += cacheWrite;
      });

      pi.registerCommand('cache', {
        description: 'Show prompt cache hit rate and prefix stability for this session',
        handler: async (_args, ctx) => {
          if (state.requests === 0) {
            ctx.ui.notify('Prompt cache: no completed model requests in this session yet.', 'info');
            return;
          }
          const cumulativePct = ((state.totalCacheReadTokens / Math.max(1, state.totalInputTokens)) * 100).toFixed(1);
          const lastPct = ((state.lastCacheReadTokens / Math.max(1, state.lastInputTokens)) * 100).toFixed(1);
          const rejected = [...(rejectedFieldsByEndpoint.get(state.endpointKey) ?? [])];
          const lines = [
            `Prompt Cache (${state.requests} reqs): cumulative ${cumulativePct}% (${state.totalCacheReadTokens.toLocaleString()}/${state.totalInputTokens.toLocaleString()})`,
            `Last turn: ${lastPct}% (${state.lastCacheReadTokens.toLocaleString()}/${state.lastInputTokens.toLocaleString()})${state.lastCacheWriteTokens > 0 ? `, write ${state.lastCacheWriteTokens.toLocaleString()}` : ''}`,
            `Prefix drift events: ${state.prefixChanges} · Key: ${state.lastPromptCacheKey ? 'active' : 'none'}${rejected.length ? ` · Stripped: ${rejected.join(', ')}` : ''}`,
          ];
          ctx.ui.notify(lines.join('\n'), 'info');
        },
      });
    },
  };
}
