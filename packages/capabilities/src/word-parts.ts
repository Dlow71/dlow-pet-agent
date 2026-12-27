import { unzipSync } from 'fflate';

// Browse local media/tables on demand with a bounded archive and only
// inflate parts that the picker explicitly requested.
export function readWordParts(bytes: Uint8Array, selected: Set<string>, requireSize = false) {
  const seen = new Set<string>();
  let size = 0;
  return unzipSync(bytes, {
    filter: (entry) => {
      size += entry.originalSize;
      if (size > 96 * 1024 * 1024 || seen.has(entry.name) || seen.size >= 2000)
        throw new Error('Invalid Word archive');
      seen.add(entry.name);
      if (!selected.has(entry.name)) return false;
      if (entry.originalSize <= 12 * 1024 * 1024) return true;
      if (requireSize) throw new Error('Word part too large');
      return false;
    },
  });
}
