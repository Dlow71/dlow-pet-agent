// Word keeps the caption, the drawing/table and its mentions in different
// paragraphs. Normalize only label punctuation and full-width letters/digits.
// The matched spans stay in the original text's UTF-16 coordinate system.
export type CaptionKind = 'figure' | 'table';
export type ObjectNumber = {
  kind: CaptionKind;
  key: string;
  number: string;
  label: string;
  index: number;
};

// Keep the kind in the identity. E.g. table 5-1 and figure 5-1 are unrelated.
// Allow chapters and appendix letters. An English word must end after the
// number; the corresponding Chinese label can touch the next Han character.
const marker =
  /(图表?|圖表?|表|\b(?:figure|fig\.?|table))\s{0,8}((?:[A-Za-z][.-]?)?\d{1,4}(?:[.-]\d{1,4}){0,3}|[零〇一二三四五六七八九十百]{1,5})(?![A-Za-z\d]|[.-]\d)/giu;
// "把两张表一一配对" contains no numbered table. A sequence of unrelated
// Chinese digits is a poor substitute for an ordinal written in Chinese.
const ordinal =
  /^(?:[零〇一二三四五六七八九]|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九]百(?:零[一二三四五六七八九]|[一二三四五六七八九]十[一二三四五六七八九]?)?)$/u;
export function foldLabel(s: string) {
  return s
    .replace(/[０-９Ａ-Ｚａ-ｚ．－]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[‐‑‒–—−]/gu, '-');
}
export function* objectNumbers(s: string): IterableIterator<ObjectNumber> {
  const text = foldLabel(s);
  for (const hit of text.matchAll(marker)) {
    const index = hit.index!;
    const [raw, prefix, id] = hit;
    const after = text[index + raw.length] ?? '';
    if (prefix === '表' && /[列仪课报图圖钟时]/u.test(text[index - 1] ?? '')) continue;
    if (/[图圖]/u.test(prefix) && /[地试企]/u.test(text[index - 1] ?? '')) continue;
    if (
      !/\d/.test(id) &&
      (!ordinal.test(id) ||
        /[A-Za-z]/.test(prefix) ||
        /[零〇一二三四五六七八九十百千万亿个张份项致并直起]/u.test(after))
    )
      continue;
    const number = id.toUpperCase().replaceAll('.', '-');
    const kind = /^(?:表|table)$/i.test(prefix) ? 'table' : 'figure';
    yield {
      kind,
      key: kind + '-' + number,
      number,
      label: s.slice(index, index + raw.length),
      index,
    };
  }
}

// The caller must also establish a structural association. A mention at the
// start of a sentence following a diagram is not necessarily its caption.
export function numberedCaption(s: string, kind: CaptionKind) {
  const text = s.trim();
  if (!text || text.length > 200) return;
  const hit = objectNumbers(text).next().value as ObjectNumber | undefined;
  if (!hit || hit.index !== 0 || hit.kind !== kind) return;
  const title = text
    .slice(hit.label.length)
    .replace(/^[\s:：、.．—–-]+/u, '')
    .trim();
  if (
    /^(?:的|所示|给出|显示|中[的可列]|表明|展示了|列出|可见|可知|说明了|反映了|说明如下|(?:shows?|gives?|illustrates?|lists?|presents?|indicates?|depicts?|summari[sz]es?|reports?|compares?|contains?|is|provides?)\b)/iu.test(
      title,
    )
  )
    return;
  return { ...hit, title };
}
