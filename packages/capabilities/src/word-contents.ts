import type { Element } from '@xmldom/xmldom';

export type ContentsEntry = { target?: number };
const attr = (el: Element, k: string) => el.getAttributeNS(el.namespaceURI, k) ?? '';

// A TOC result can span many paragraphs and contain a nested PAGEREF in
// every one. Track instructions during the existing accepted-text walk.
// Never infer an editable heading or a jump target from dotted text alone.
export function contentsReader() {
  const stack: { code: string; toc?: boolean }[] = [];
  const bookmarks = new Map<string, number>();
  const entries = new Map<number, Set<string>>();
  let active = 0;
  function mark(i: number, name?: string) {
    let refs = entries.get(i);
    if (!refs) entries.set(i, (refs = new Set()));
    if (name) refs.add(name);
  }
  function instruction(code: string, i: number) {
    if (/^\s*TOC(?:\s|\\|$)/i.test(code)) {
      mark(i);
      return true;
    }
    if (active) {
      const ref = /^\s*PAGEREF\s+(?:"([^"]+)"|([^\s\\]+))/i.exec(code);
      if (ref) mark(i, ref[1] || ref[2]);
    }
    return false;
  }
  return {
    visit(e: Element, i: number) {
      switch (e.localName) {
        case 'p':
          if (active) mark(i);
          break;
        case 'bookmarkStart': {
          const name = attr(e, 'name');
          if (name) bookmarks.set(name, bookmarks.has(name) ? -1 : i);
          break;
        }
        case 'hyperlink':
          if (active) mark(i, attr(e, 'anchor'));
          break;
        case 'fldSimple':
          instruction(attr(e, 'instr'), i);
          break;
        case 'instrText': {
          const field = stack.at(-1);
          if (field && field.code.length < 512) field.code += (e.textContent ?? '').slice(0, 512);
          break;
        }
        case 'fldChar': {
          const type = attr(e, 'fldCharType');
          if (type === 'begin') stack.push({ code: '' });
          if (type === 'separate') {
            const field = stack.at(-1);
            if (field && !field.toc && instruction(field.code, i)) {
              field.toc = true;
              active++;
            }
          }
          if (type === 'end' && stack.pop()?.toc) active--;
          break;
        }
      }
    },
    finish(lines: { text: string; contents?: ContentsEntry }[]) {
      for (const [i, names] of entries) {
        if (!lines[i].text.trim()) continue;
        const target = names.size === 1 ? bookmarks.get(names.values().next().value!) : undefined;
        // Targets are one-based source w:p ordinals, like comment anchors.
        lines[i].contents =
          target !== undefined && target >= 0 && !entries.has(target) ? { target: target + 1 } : {};
      }
    },
  };
}
