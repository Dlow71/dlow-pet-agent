import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { AssistantMessage, Model } from '@earendil-works/pi-ai';
import type { ContextUsage } from '@dlow-pet/contracts';
import {
  estimateTokens,
} from '@earendil-works/pi-coding-agent';

/** Conservative multilingual fallback. Image payload bytes are not text tokens. */
export function estimateMessageTokens(message: AgentMessage): number {
  const wire = JSON.stringify(message, (_key, value) =>
    value && typeof value === 'object' && value.type === 'image' && typeof value.data === 'string'
      ? { ...value, data: '' }
      : value,
  );
  return Math.max(estimateTokens(message), Math.ceil(Buffer.byteLength(wire, 'utf8') / 3));
}

export function estimateRequestUsage(
  messages: AgentMessage[],
  model: Model<any>,
  previous?: ContextUsage | null,
  compactedAt?: number,
): ContextUsage {
  const requestEstimate = { messages: 0, system: 0, tools: 0 };
  for (const message of messages) {
    if (message.role === 'system') {
      requestEstimate.system += estimateMessageTokens({ ...message, toolsAdded: undefined });
      if (message.toolsAdded?.length)
        requestEstimate.tools += Math.ceil(
          Buffer.byteLength(JSON.stringify(message.toolsAdded), 'utf8') / 3,
        );
    } else requestEstimate.messages += estimateMessageTokens(message);
  }
  const rawEstimate = requestEstimate.messages + requestEstimate.system + requestEstimate.tools;
  const lastAssistant = messages.findLast((message) => message.role === 'assistant');
  const sameModel =
    previous?.modelId === model.id &&
    previous.baseUrl === model.baseUrl &&
    previous.api === model.api;
  // Usage before a compaction or model switch describes a different projection/tokenizer.
  const validPreviousUsage =
    sameModel && (!compactedAt || (lastAssistant?.timestamp ?? 0) > compactedAt);
  const usedTokens = validPreviousUsage
    ? Math.max(rawEstimate, (lastAssistant?.role === 'assistant' ? (lastAssistant.usage?.input ?? 0) + (lastAssistant.usage?.output ?? 0) + (lastAssistant.usage?.cacheRead ?? 0) + (lastAssistant.usage?.cacheWrite ?? 0) : 0))
    : rawEstimate;
  const history = messages.filter((message) => message.role !== 'system');
  return {
    modelId: model.id,
    baseUrl: model.baseUrl ?? '',
    api: model.api === 'anthropic-messages' ? 'anthropic-messages' : model.api === 'openai-responses' ? 'openai-responses' : 'openai-completions',
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxTokens,
    usedTokens,
    source: 'estimated',
    updatedAt: Date.now(),
    revision: (previous?.revision ?? 0) + 1,
    requestEstimate,
    compactedAt,
    canCompact: history.length > 1,
  };
}

export function completeContextUsage(
  current: ContextUsage,
  message: AssistantMessage,
): ContextUsage {
  const usage = message.usage;
  const valid = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const input =
    usage && valid(usage.input) && valid(usage.cacheRead) && valid(usage.cacheWrite)
      ? usage.input + usage.cacheRead + usage.cacheWrite
      : 0;
  const reported =
    input > 0 && valid(usage?.output) && !['aborted', 'error'].includes(message.stopReason);
  return {
    ...current,
    usedTokens: reported
      ? input + usage.output
      : current.usedTokens + estimateMessageTokens(message),
    source: reported ? 'provider' : 'estimated',
    revision: current.revision + 1,
    updatedAt: Date.now(),
    canCompact: !['aborted', 'error'].includes(message.stopReason) || current.canCompact,
    ...(reported
      ? {
          lastResponse: {
            inputTokens: input,
            outputTokens: usage.output,
            // The SDK defaults missing cache data to zero; only a positive value proves it was reported.
            cacheReadTokens: usage.cacheRead > 0 ? usage.cacheRead : null,
            reasoningTokens: valid(usage.reasoning) && usage.reasoning > 0 ? usage.reasoning : null,
          },
        }
      : { lastResponse: undefined }),
  };
}
