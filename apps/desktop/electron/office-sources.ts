import { sourceCatalogLimit, type ResearchSource } from '../../../packages/contracts/src/office';
import type { Store } from './store';

// The normal snapshot is limited to 200 recent assets across all chats.
// Look up only file metadata for this conversation when the picker is opened.
// Never send the stored digest, local path or extracted text to the picker.
export function sessionSources(store: Store, session: string) {
  const rows = store.all(
    `SELECT id,name,kind,created_at,size,sha256 FROM assets
    WHERE session_id=? AND extension IN ('docx','xlsx','pptx','pdf','txt','md','csv')
    ORDER BY created_at DESC,rowid DESC LIMIT ?`,
    session,
    sourceCatalogLimit + 1,
  );
  const truncated = rows.length > sourceCatalogLimit;
  if (truncated) {
    rows.pop();
    // Old pins remain available. Preserve their identity even if several
    // identically named files have aged out of the regular list.
    const listed = new Set(rows.map((r) => r.id));
    const older = store.all(
      `SELECT id,name,kind,created_at,size,sha256 FROM assets
         WHERE session_id=? AND id IN (SELECT asset_id FROM office_source_pins WHERE asset_id IS NOT NULL)
         ORDER BY created_at DESC,rowid DESC`,
      session,
    );
    for (const row of older) if (!listed.has(row.id)) rows.push(row);
  }
  const groups = new Map<string, Map<string, { variant: number; copies: number }>>();
  // Assign an ordinal by first import, even when the same content is imported
  // again later. Keep every copy available for its own history and checklist.
  const ordered = rows.reverse().map((row) => {
    const name = row.name.normalize('NFC').toLowerCase();
    let variants = groups.get(name);
    if (!variants) groups.set(name, (variants = new Map()));
    let variant = variants.get(row.sha256);
    if (!variant) variants.set(row.sha256, (variant = { variant: variants.size + 1, copies: 0 }));
    return { row, variants, variant, copy: ++variant.copies };
  });
  const assets: ResearchSource[] = ordered.reverse().map(({ row, variants, variant, copy }) => ({
    name: row.name,
    source: { assetId: row.id },
    imported: {
      at: row.created_at,
      size: row.size,
      artifact: row.kind === 'artifact',
      variant: variant.variant,
      variants: variants.size,
      copy,
      copies: variant.copies,
    },
  }));
  return { assets, truncated };
}
