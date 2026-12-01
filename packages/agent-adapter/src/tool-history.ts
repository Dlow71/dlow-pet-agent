import type { ChatMessage } from '@dlow-pet/contracts';

export function findToolMessage(
  messages: ChatMessage[],
  callId: string,
  runId?: string,
): ChatMessage | undefined {
  // Providers can reuse call IDs in later turns. Always resolve the newest
  // matching row, and scope runtime updates to their owning run.
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.tool?.callId === callId && (runId == null || message.tool.runId === runId))
      return message;
  }
}

export function finishToolMessage(
  messages: ChatMessage[],
  callId: string,
  status: 'completed' | 'failed' | 'interrupted',
  completedAt = Date.now(),
  runId?: string,
): ChatMessage | undefined {
  const message = findToolMessage(messages, callId, runId);
  if (!message?.tool || message.tool.status !== 'running') return;
  message.tool = { ...message.tool, status, completedAt };
  message.status = status === 'failed' ? 'failed' : 'committed';
  return message;
}

export function interruptToolMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.flatMap((message) => {
    if (message.tool?.status !== 'running') return [];
    // No completion timestamp: an interrupted process has no verified end time.
    message.tool = { ...message.tool, status: 'interrupted' };
    message.status = 'committed';
    return [message];
  });
}
