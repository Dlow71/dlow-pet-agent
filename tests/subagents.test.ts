import { expect, test } from 'bun:test';
import type { AssistantMessage } from '../packages/agent-adapter/node_modules/@earendil-works/pi-ai';
import { AssistantMessageEventStream } from '../packages/agent-adapter/node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js';
import { createSubagentTool } from '../packages/agent-adapter/src/subagents';

test('delegated Pi agents propagate parent cancellation to every provider signal', async () => {
  const signals: AbortSignal[] = [];
  let ready!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const tool = createSubagentTool({
    model: {
      id: 'fixture',
      name: 'Fixture',
      api: 'openai-completions',
      provider: 'fixture',
      baseUrl: 'http://localhost',
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 8192,
      maxTokens: 1024,
    },
    thinkingLevel: 'off',
    tools: [],
    instructions: '',
    redact: (text) => text,
    streamFn: (_model, _context, options) => {
      const stream = new AssistantMessageEventStream();
      const signal = options!.signal!;
      signals.push(signal);
      signal.addEventListener(
        'abort',
        () => {
          const message: AssistantMessage = {
            role: 'assistant',
            content: [],
            api: 'openai-completions',
            provider: 'fixture',
            model: 'fixture',
            stopReason: 'aborted',
            errorMessage: 'Cancelled',
            timestamp: Date.now(),
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          };
          stream.push({ type: 'error', reason: 'aborted', error: message });
          stream.end();
        },
        { once: true },
      );
      if (signals.length === 2) ready();
      return stream;
    },
  });
  const controller = new AbortController();
  const result = tool
    .execute(
      'fixture',
      {
        tasks: [
          { name: 'One', task: 'Review one.' },
          { name: 'Two', task: 'Review two.' },
        ],
      },
      controller.signal,
    )
    .then(
      () => 'completed',
      (error) => error.message,
    );
  await started;
  controller.abort();
  expect(await result).toBe('Task cancelled');
  expect(signals.length).toBe(2);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
});
