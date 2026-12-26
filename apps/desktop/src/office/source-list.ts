import {
  sourceLimit,
  referenceFile,
  type ResearchSource,
  type OfficeSource,
} from '../../../../packages/contracts/src/office';

export type SourceItem = ResearchSource & { id: string; pinned: boolean };

export function sourceId(source: OfficeSource) {
  return 'assetId' in source
    ? 'attachment:' + source.assetId
    : source.workspaceId + ':' + source.path;
}

// Stable identifiers keep the selected files attached to the same sources
// across rescans, pin sorting, and duplicate names in different places.
export function sourceList(
  active: OfficeSource,
  pins: ResearchSource[],
  assets: ResearchSource[],
  folder: ResearchSource[],
) {
  const items = new Map<string, SourceItem>(),
    exclude = sourceId(active);
  const add = (item: ResearchSource, pinned = false) => {
    const id = sourceId(item.source);
    if (exclude === id || items.has(id) || !referenceFile.test(item.name)) return;
    if ('path' in item.source && /(^|\/)(\.|~\$)|[\\:\x00-\x1f]/.test(item.source.path)) return;
    items.set(id, { ...item, id, pinned });
  };
  for (const item of pins) add(item, true);
  for (const item of assets) add(item);
  for (const item of folder) add(item);
  return items;
}

export function sourceSelection(items: Map<string, SourceItem>, current?: string[]) {
  if (current) return current.filter((id) => items.has(id)).slice(0, sourceLimit);
  const initial: string[] = [];
  for (const item of items.values()) {
    if (!item.pinned || initial.length >= sourceLimit) break;
    initial.push(item.id);
  }
  return initial;
}
