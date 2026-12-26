const noteLimit = 24000;

// Treat one contiguous run of changed lines as a conservative edit. Shared
// prefix and suffix must match exactly, including blank lines and numbering.
function edit(base: string[], text: string) {
  const next = text.split('\n');
  let start = 0,
    end = base.length,
    stop = next.length;
  while (start < end && start < stop && base[start] === next[start]) start++;
  while (end > start && stop > start && base[end - 1] === next[stop - 1]) {
    end--;
    stop--;
  }
  return { start, end, lines: next.slice(start, stop) };
}

/** Only ever a proposal. Overlapping changes require a human choice and a
 * subsequent explicit save using the new revision. No character truncation. */
export function mergeNotes(base: string, local: string, saved: string): string | undefined {
  if (local === saved || local === base) return saved;
  if (saved === base) return local;
  if (!local.trim() || !saved.trim()) return;
  let result: string;
  if (!base) result = saved + '\n\n' + local;
  else {
    const lines = base.split('\n');
    const changes = [edit(lines, saved), edit(lines, local)].sort(
      (a, b) => a.start - b.start || a.end - b.end,
    );
    const [a, b] = changes;
    if (a.end > b.start) return;
    if (a.start === b.start && a.end === b.end && a.start !== lines.length) return;
    // Apply from right to left so an insertion cannot move the other edit.
    for (const { start, end, lines: patch } of changes.reverse()) {
      lines.splice(start, end - start, ...patch);
    }
    result = lines.join('\n');
  }
  return result.length <= noteLimit ? result : undefined;
}

export function clipText(label: string, text: string, display?: string) {
  return '[' + label + ']\n' + text + (display && display !== text ? '\n' + display : '');
}
