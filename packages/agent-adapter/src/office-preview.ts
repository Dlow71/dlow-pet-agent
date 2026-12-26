import { reviewChange, type OfficeChange, type OfficeRequest } from '../../contracts/src/office';

// Preview only complete objects in the top-level "changes" array. Unfinished strings,
// reasoning, remote instructions, and unrelated JSON never reach the preview.
export function changeReader(request: OfficeRequest, preview: (item: OfficeChange) => void) {
  const used = new Set<number>();
  let text = '',
    depth = 0,
    quoted = false,
    escaped = false,
    array = false,
    start = -1,
    stopped = false;
  return (delta: string) => {
    if (stopped) return;
    const pos = text.length;
    if (pos + delta.length > 128000) {
      stopped = true;
      return;
    }
    text += delta;
    for (let i = pos; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') quoted = false;
        continue;
      }
      if (c === '"') {
        quoted = true;
        continue;
      }
      if (c === '[' || c === '{') {
        if (depth === 1 && c === '[')
          array = /"changes"\s*:\s*$/.test(text.slice(Math.max(0, i - 200), i));
        if (array && depth === 2 && c === '{') start = i;
        depth++;
      } else if (c === ']' || c === '}') {
        depth--;
        if (depth === 1) array = false;
        if (array && depth === 2 && c === '}' && start >= 0) {
          let item: OfficeChange;
          try {
            item = reviewChange(request, JSON.parse(text.slice(start, i + 1)));
            if (used.has(item.id)) throw new Error('Invalid review data');
          } catch {
            // The authoritative response validator will report malformed output.
            stopped = true;
            return;
          }
          start = -1;
          used.add(item.id);
          preview(item);
        }
      }
    }
  };
}
