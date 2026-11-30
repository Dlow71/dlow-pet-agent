import type { AgentMessage, StreamFn } from '@earendil-works/pi-agent-core';
import type { Model } from '@earendil-works/pi-ai';
import {
  estimateContextTokens,
  generateSummary,
} from '../node_modules/@earendil-works/pi-coding-agent/dist/core/compaction/compaction.js';

export interface ContextCheckpoint {
  summary: string;
  through: number;
  historyLength: number;
  createdAt: number;
}

/** Keep the original transcript intact; only the request projection is compacted. */
export async function compactContext(options: {
  messages: AgentMessage[];
  checkpoint?: ContextCheckpoint;
  model: Model<any>;
  apiKey: string;
  streamFn: StreamFn;
  signal?: AbortSignal;
  force?: boolean;
  enabled?: boolean;
  save: (checkpoint: ContextCheckpoint) => void;
}) {
  const { model, checkpoint } = options;
  // Pi 1.6 carries the system prompt AND tool schema in system messages. Keep those
  // outside checkpoint offsets; the session is reconstructed with a fresh system record.
  const systems = options.messages.filter((message) => message.role === 'system');
  const messages = options.messages.filter((message) => message.role !== 'system');
  const prefix: AgentMessage[] = checkpoint
    ? [
        {
          role: 'user',
          content: `[Earlier conversation summary]\n${checkpoint.summary}`,
          timestamp: checkpoint.createdAt,
        },
      ]
    : [];
  const offset = checkpoint?.through ?? 0;
  const current = [...systems, ...prefix, ...messages.slice(offset)];
  const measured = Math.ceil(Buffer.byteLength(JSON.stringify(current)) / 3);
  let lastAssistant = messages.length - 1;
  while (lastAssistant >= 0 && messages[lastAssistant].role !== 'assistant') lastAssistant--;
  const usage =
    lastAssistant >= (checkpoint?.historyLength ?? 0) ? estimateContextTokens(current).tokens : 0;
  const estimate = Math.max(measured, usage);
  const threshold = Math.max(
    2048,
    model.contextWindow - model.maxTokens - Math.min(8192, model.contextWindow / 4),
  );
  if (!options.force && (options.enabled === false || estimate < threshold)) return current;
  let size = 0;
  let cut = messages.length - 1;
  const keepTokens = Math.min(16000, Math.max(1000, model.contextWindow / 5));
  for (let i = messages.length - 1; i > offset; i--) {
    size += Math.ceil(Buffer.byteLength(JSON.stringify(messages[i])) / 3);
    if (size > keepTokens && messages[i].role !== 'toolResult') {
      cut = i;
      break;
    }
  }
  while (cut > offset && messages[cut]?.role === 'toolResult') cut--;
  if (cut <= offset) {
    if (options.force) throw new Error('Not enough completed history to compact yet');
    return current;
  }
  const summary = await generateSummary(
    [...prefix, ...messages.slice(offset, cut)],
    model,
    2048,
    options.apiKey,
    undefined,
    options.signal,
    undefined,
    undefined,
    'off',
    options.streamFn,
  );
  const next = { summary, through: cut, historyLength: messages.length, createdAt: Date.now() };
  options.save(next);
  return [
    ...systems,
    {
      role: 'user' as const,
      content: `[Earlier conversation summary]\n${summary}`,
      timestamp: next.createdAt,
    },
    ...messages.slice(cut),
  ];
}
