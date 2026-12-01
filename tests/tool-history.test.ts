import { describe, expect, test } from 'bun:test';
import type { ChatMessage } from '../packages/contracts/src';
import {
  findToolMessage,
  finishToolMessage,
  interruptToolMessages,
} from '../packages/agent-adapter/src/tool-history';

function call(id: string): ChatMessage {
  return {
    id,
    role: 'tool',
    text: 'partial output',
    createdAt: 100,
    tool: { callId: id, name: 'bash', startedAt: 100, status: 'running' },
  };
}

describe('durable tool history', () => {
  test('same-name concurrent calls finish independently and repeated completion is idempotent', () => {
    const messages = [call('a'), call('b')];
    expect(finishToolMessage(messages, 'b', 'failed', 500)).toBe(messages[1]);
    expect(messages[0].tool?.status).toBe('running');
    expect(messages[1].tool).toEqual({
      callId: 'b',
      name: 'bash',
      startedAt: 100,
      completedAt: 500,
      status: 'failed',
    });
    expect(messages[1].status).toBe('failed');
    expect(messages[1].text).toBe('partial output');
    expect(finishToolMessage(messages, 'b', 'completed', 700)).toBeUndefined();
    expect(finishToolMessage(messages, 'missing', 'completed')).toBeUndefined();
    expect(messages[1].tool?.completedAt).toBe(500);
  });
  test('reused provider call IDs cannot replace or finish an earlier run', () => {
    const previous = call('reused');
    previous.tool!.runId = 'old-run';
    finishToolMessage([previous], 'reused', 'completed', 200, 'old-run');
    const current = call('reused');
    current.id = 'new-row';
    current.tool!.runId = 'new-run';
    const messages = [previous, current];
    expect(findToolMessage(messages, 'reused', 'new-run')).toBe(current);
    expect(findToolMessage(messages, 'reused', 'missing-run')).toBeUndefined();
    finishToolMessage(messages, 'reused', 'failed', 600, 'new-run');
    expect(previous.tool?.status).toBe('completed');
    expect(previous.tool?.completedAt).toBe(200);
    expect(current.tool?.status).toBe('failed');
    expect(finishToolMessage(messages, 'reused', 'completed', 700, 'missing-run')).toBeUndefined();
  });
  test('interruption preserves partial output and old transcripts without inventing completion times', () => {
    const legacy: ChatMessage = { id: 'legacy', role: 'tool', text: 'old output', createdAt: 1 };
    const messages = [call('pending'), call('done'), legacy];
    finishToolMessage(messages, 'done', 'completed', 200);
    expect(interruptToolMessages(messages)).toEqual([messages[0]]);
    expect(messages[0].tool?.status).toBe('interrupted');
    expect(messages[0].tool?.completedAt).toBeUndefined();
    expect(messages[0].text).toBe('partial output');
    expect(messages[1].tool?.status).toBe('completed');
    expect(legacy.tool).toBeUndefined();
    expect(interruptToolMessages(messages)).toEqual([]);
  });
});
