// 16:9 artboard in typographic points. The layout editor and the native
// exporter both use these measurements. Stored text is never line-broken,
// summarized or otherwise changed by the preview.
export type Rect = { x: number; y: number; w: number; h: number };
export type TextRole = 'title' | 'takeaway' | 'point' | 'ordinal' | 'caption' | 'folio';
export type SlideText = Rect & {
  kind: 'text';
  role: TextRole;
  text: string;
  color: string;
  size: number;
  serif: boolean;
  bold: boolean;
  align: 'left' | 'center' | 'right';
  lines: string[];
  overflow: boolean;
};
export type SlideRule = Rect & { kind: 'rule'; color: string; stroke: number };
export type SlideMedia = Rect & { kind: 'media' };
export type SlideElement =
  SlideText | SlideRule | SlideMedia | import('./slide-table').SlideTableBlock;

function advance(c: string) {
  if (/[\u0300-\u036f\ufe0e\ufe0f\u200d]/u.test(c)) return 0;
  if (/[.,:;!|iIl' ~\x60]/.test(c)) return 0.31;
  if (/[mwWM%@&]/.test(c)) return 0.91;
  if (/[A-Z]/.test(c)) return 0.71;
  if (/[a-z\d]/.test(c)) return 0.56;
  if (c.charCodeAt(0) <= 255) return 0.55;
  if (/[‐–‘’“”]/u.test(c)) return 0.61;
  return 1;
}
export function ems(text: string) {
  let width = 0;
  for (const c of text) width += advance(c);
  return width;
}

const chunks = /[A-Za-zÀ-ÿ0-9]+(?:['’.-][A-Za-zÀ-ÿ0-9]+)*|[^\S\r\n]+|./gu;
const closing = /^[，。！？：；、）】》”’」』,.:;!?%\])…]/u;
const opening = /[（【《“‘「『[(]$/u;
// Keep opening punctuation with the next word and closing punctuation with
// the preceding one. Simply allowing a final comma to run past the edge can
// put a whole closing quote or a percent sign inside the next text box.
function wrap(input: string, limit: number) {
  const lines: string[] = [];
  for (const row of input.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '',
      width = 0;
    function add(token: string, cost: number) {
      if (line && width + cost > limit) {
        if (line.trim()) lines.push(line.trimEnd());
        line = '';
        width = 0;
      }
      if (!line && !token.trim()) return;
      line += token;
      width += cost;
    }
    const tokens = row.trimEnd().match(chunks) ?? [];
    let group = '';
    for (let i = 0; i < tokens.length; i++) {
      group += tokens[i];
      if (i + 1 < tokens.length && (opening.test(tokens[i]) || closing.test(tokens[i + 1])))
        continue;
      const cost = ems(group);
      if (cost <= limit) add(group, cost);
      else for (const c of group) add(c, advance(c));
      group = '';
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

export function typeset(
  text: string,
  role: TextRole,
  rect: Rect,
  opts: {
    color: string;
    max: number;
    min: number;
    bold?: boolean;
    serif?: boolean;
    align?: SlideText['align'];
    maxLines?: number;
  },
): SlideText {
  const { bold = false, serif = false, align = 'left', color } = opts;
  // Reserve space for native font substitution and East Asian punctuation.
  const room = rect.w * (serif ? 0.914 : bold ? 0.921 : 0.95);
  const requested = Math.max(opts.min, opts.max);
  const characters = ems(text);
  const limit = Math.ceil(
    Math.sqrt(Math.max(1, (room * rect.h) / (Math.max(1, characters) * 1.24))),
  );
  let size = Math.max(opts.min, Math.min(requested, limit));
  for (; ; size--) {
    const lines = wrap(text, room / size);
    const overflow =
      lines.length * size * 1.38 > rect.h + 1 || lines.length > (opts.maxLines ?? Infinity);
    // A two-character tail at the end of a headline looks accidental.
    // Try a slightly smaller single line before accepting it.
    const tail = lines[lines.length - 1];
    const orphan =
      (role === 'title' || role === 'takeaway') &&
      !/[\r\n]/.test(text) &&
      lines.length === 2 &&
      ems(tail) < Math.min(4, characters * 0.22);
    if (size <= opts.min || (!overflow && (!orphan || size < requested * 0.84)))
      return {
        kind: 'text',
        text,
        role,
        ...rect,
        size,
        color,
        bold,
        serif,
        align,
        lines,
        overflow,
      };
  }
}
