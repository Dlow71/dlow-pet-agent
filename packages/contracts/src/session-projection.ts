/** Pure, read-only JSONL projection shared with Host; it never loads the Pi runtime. */
export function projectSessionJsonl(text: string): Record<string, any> {
  const entries = text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const header = entries.shift();
  if (header?.type !== 'session' || header.version !== 3) throw new Error('Unsupported Pi session header');
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const branch: any[] = [];
  const seen = new Set<string>();
  let cursor = entries.at(-1);
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id); branch.unshift(cursor); cursor = byId.get(cursor.parentId);
  }
  const state = [...branch].reverse().find(entry => entry.type === 'custom' && entry.customType === 'dlow:state')?.data ?? {};
  // Older display projections have UUIDs unrelated to native tree entries. Match in
  // branch order and only on exact content; unmatched legacy rows cannot be forked.
  const native = branch.filter(entry => entry.type === 'message');
  let messageIndex = 0;
  const messages = (state.messages ?? []).map((message: any) => {
    const index = native.findIndex((entry, i) => {
      if (i < messageIndex) return false;
      if (message.entryId) return entry.id === message.entryId;
      const value = entry.message, role = value.role === 'toolResult' ? 'tool' : value.role;
      const text = typeof value.content === 'string' ? value.content : (value.content ?? []).filter((part: any) => part.type === 'text').map((part: any) => part.text).join('\n');
      return role === message.role && text === message.text && (role !== 'tool' || value.toolCallId === message.tool?.callId);
    });
    if (index < 0) return { ...message, entryId: undefined };
    messageIndex = index + 1;
    return { ...message, entryId: native[index].id };
  });
  const children = new Map<string, number>();
  for (const entry of entries) if (entry.parentId) children.set(entry.parentId, (children.get(entry.parentId) ?? 0) + 1);
  return {
    version: 1, id: header.id, title: '', createdAt: Date.parse(header.timestamp),
    updatedAt: Date.parse(entries.at(-1)?.timestamp ?? header.timestamp), requests: {}, operations: {},
    ...state,
    messages,
    agentMessages: branch.filter(entry => entry.type === 'message').map(entry => entry.message),
    leafId: entries.at(-1)?.id ?? null,
    branchCount: 1 + [...children.values()].reduce((sum, count) => sum + Math.max(0, count - 1), 0),
  };
}
