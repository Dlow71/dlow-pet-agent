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
  const children = new Map<string, number>();
  for (const entry of entries) if (entry.parentId) children.set(entry.parentId, (children.get(entry.parentId) ?? 0) + 1);
  return {
    version: 1, id: header.id, title: '', createdAt: Date.parse(header.timestamp),
    updatedAt: Date.parse(entries.at(-1)?.timestamp ?? header.timestamp), messages: [], requests: {}, operations: {},
    ...state,
    agentMessages: branch.filter(entry => entry.type === 'message').map(entry => entry.message),
    leafId: entries.at(-1)?.id ?? null,
    branchCount: 1 + [...children.values()].reduce((sum, count) => sum + Math.max(0, count - 1), 0),
  };
}
