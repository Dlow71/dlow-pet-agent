import { select, type Piece, type Slice } from './document';

// Read only the literal text nodes. Paragraph labels, navigation, the next
// page and the sidebar are outside the range. DOM and Word use UTF-16 offsets.
export function readerSelection(
  container: HTMLElement,
  pieces: Piece[],
  selection = window.getSelection(),
) {
  if (!selection?.rangeCount || selection.isCollapsed) return [];
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return [];
  const selections: Slice[] = [];
  for (const node of container.querySelectorAll<HTMLElement>('[data-text-index]')) {
    if (!range.intersectsNode(node)) continue;
    const index = Number(node.dataset.textIndex);
    const piece = pieces[index];
    if (!piece || node.textContent !== piece.text) throw new Error('Review scope changed');
    const position = (edge: Node, offset: number, fallback: number) => {
      if (!node.contains(edge)) return fallback;
      const prefix = document.createRange();
      prefix.selectNodeContents(node);
      prefix.setEnd(edge, offset);
      return prefix.toString().length;
    };
    const start = position(range.startContainer, range.startOffset, 0);
    const end = position(range.endContainer, range.endOffset, piece.text.length);
    if (start >= end || !piece.text.slice(start, end).trim()) continue;
    if (
      [start, end].some(
        (at) => at > 0 && at < piece.text.length && /[\udc00-\udfff]/.test(piece.text[at]),
      )
    )
      throw new Error('Select text first');
    selections.push(select(piece, start, end - start));
  }
  return selections;
}

export function visibleParagraph(area: HTMLElement | null, selector: string) {
  if (!area) return;
  const viewport = area.getBoundingClientRect();
  const guard = viewport.top + Math.min(70, viewport.height * 0.2);
  let first: HTMLElement | undefined;
  for (const line of area.querySelectorAll<HTMLElement>(selector)) {
    const box = line.getBoundingClientRect();
    if (box.bottom <= viewport.top || box.top >= viewport.bottom || !box.height) continue;
    first ??= line;
    if (box.bottom >= guard) return line;
  }
  return first;
}
