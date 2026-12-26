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

// A label is for the UI and quoted excerpt only. Never derive a file path,
// an edit target or an import identifier from its display name.
export function sourceInfo(item: ResearchSource, t: (key: string) => string) {
  const data = item.imported;
  const origin =
    'path' in item.source
      ? t('Project file')
      : data?.artifact
        ? t('Generated file')
        : t('Conversation attachment');
  const identity = [
    data && data.variants > 1 && t('Content version') + ' ' + data.variant + '/' + data.variants,
    data && data.copies > 1 && t('Identical copy') + ' ' + data.copy + '/' + data.copies,
  ]
    .filter(Boolean)
    .join(' · ');
  let details = '';
  if (data) {
    const d = new Date(data.at);
    const fields = [
      d.getMonth() + 1,
      d.getDate(),
      d.getHours(),
      d.getMinutes(),
      d.getSeconds(),
    ].map((n) => String(n).padStart(2, '0'));
    const time =
      d.getFullYear() + '-' + fields.slice(0, 2).join('-') + ' ' + fields.slice(2).join(':');
    const size =
      data.size < 1024
        ? data.size + ' B'
        : data.size < 1048576
          ? (data.size / 1024).toFixed(1) + ' KB'
          : (data.size / 1048576).toFixed(1) + ' MB';
    details = time + ' · ' + size;
  }
  return {
    origin,
    identity,
    details,
    shortName: identity ? item.name + ' · ' + identity : item.name,
    byline: [identity, origin, details].filter(Boolean).join(' · '),
  };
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
  const imported = new Map(assets.map((item) => [sourceId(item.source), item]));
  for (const item of pins) add(imported.get(sourceId(item.source)) ?? item, true);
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
