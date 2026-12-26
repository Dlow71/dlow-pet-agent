import { legacyAttachmentDisplay, selectedFileContext } from './message-files';
import type { ChatMessage, Session } from './index';

/** A progress entry replaces at most one display row. Only Pi owns the native entries. */
export interface SessionProgress {
  metadata: Record<string, unknown>;
  length: number;
  row?: { index: number; message: ChatMessage };
}

function displayState(branch: any[]): Record<string, any> {
  // Completed runs and older files contain full checkpoints. While a run is live
  // (also after a crash or fork), replay only changes on this leaf's ancestry.
  let checkpoint = branch.length - 1;
  while (checkpoint >= 0) {
    const entry = branch[checkpoint];
    if (entry.type === 'custom' && entry.customType === 'dlow:state') break;
    checkpoint--;
  }
  let state = branch[checkpoint]?.data ?? {};
  const messages = [...(state.messages ?? [])];
  for (let i = checkpoint + 1; i < branch.length; i++) {
    const entry = branch[i];
    if (entry.type !== 'custom' || entry.customType !== 'dlow:progress') continue;
    const { metadata, length, row } = entry.data as SessionProgress;
    if (
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > messages.length + 1 ||
      (length > messages.length && row?.index !== messages.length) ||
      (row && (!Number.isInteger(row.index) || row.index < 0 || row.index >= length))
    )
      throw new Error('Invalid conversation progress entry');
    messages.length = length;
    if (row) messages[row.index] = row.message;
    state = metadata;
  }
  return { ...state, messages };
}

/** Pure, read-only JSONL projection shared with Host; it never loads the Pi runtime. */
export function projectSessionJsonl(text: string): Record<string, any> {
  const entries = text
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const header = entries.shift();
  if (header?.type !== 'session' || header.version !== 3)
    throw new Error('Unsupported Pi session header');
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const branch: any[] = [];
  const seen = new Set<string>();
  let cursor = entries.at(-1);
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    branch.push(cursor);
    cursor = byId.get(cursor.parentId);
  }
  branch.reverse();
  const { messages, agentMessages, ...state } = projectBranch(branch);
  const children = new Map<string, number>();
  for (const entry of entries)
    if (entry.parentId) children.set(entry.parentId, (children.get(entry.parentId) ?? 0) + 1);
  return {
    version: 1,
    title: '',
    createdAt: Date.parse(header.timestamp),
    updatedAt: Date.parse(entries.at(-1)?.timestamp ?? header.timestamp),
    requests: {},
    operations: {},
    ...state,
    id: header.id,
    messages,
    agentMessages,
    leafId: entries.at(-1)?.id ?? null,
    branchCount: 1 + [...children.values()].reduce((sum, count) => sum + Math.max(0, count - 1), 0),
  };
}

/** Use the selected Pi ancestry, including messages preceding a compaction.
 * The model's compacted context is not a display transcript. */
export function projectBranch(branch: any[]): Pick<
  Session,
  'messages' | 'contextUsage' | 'usedSkills'
> & {
  agentMessages: any[];
  loadedCapabilities?: string[];
} {
  const state = displayState(branch);
  // Parallel tool results can be committed in a different order than their display
  // rows. An explicit native ID takes precedence over ordered legacy text matching.
  const native = branch.filter((entry) => entry.type === 'message');
  const positions = new Map(native.map((entry, index) => [entry.id, index]));
  let messageIndex = 0;
  const messages = state.messages.map((row: ChatMessage) => {
    const message = legacyAttachmentDisplay(row);
    if (message !== row && state.title === row.text.slice(0, 36))
      state.title = message.text.slice(0, 36);
    let index = message.entryId ? positions.get(message.entryId) : undefined;
    if (!message.entryId) {
      for (let i = messageIndex; i < native.length; i++) {
        const value = native[i].message,
          role = value.role === 'toolResult' ? 'tool' : value.role;
        if (role !== message.role || (role === 'tool' && value.toolCallId !== message.tool?.callId))
          continue;
        const text =
          typeof value.content === 'string'
            ? value.content
            : (value.content ?? [])
                .filter((part: any) => part.type === 'text')
                .map((part: any) => part.text)
                .join('\n');
        if (
          text === message.text ||
          (message.attachments && text === message.text + selectedFileContext(message.attachments))
        ) {
          index = i;
          break;
        }
      }
    }
    if (index === undefined) return { ...message, entryId: undefined };
    messageIndex = Math.max(messageIndex, index + 1);
    return { ...message, entryId: native[index].id };
  });
  return { ...state, messages, agentMessages: native.map((entry) => entry.message) };
}

/** Mark orphaned UI rows on a read projection, without rewriting the Pi history. */
export function interruptPendingMessages(messages: ChatMessage[]) {
  for (const message of messages) {
    if (message.status === 'streaming') message.status = 'failed';
    if (message.tool?.status === 'running') {
      message.tool = { ...message.tool, status: 'interrupted' };
      message.status = 'committed';
    }
  }
}
