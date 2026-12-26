// Shared by the direct tool and Pi's local JavaScript callers. Keep indexing
// independent of the use case. The model decides how to combine the results.
export type DocumentBlock = Record<string, unknown>;
const fields = ['text', 'value', 'formula', 'sheet', 'cell'] as const;

export function documentQuery(query?: string) {
  if (query === undefined) return;
  if (typeof query !== 'string' || !query.trim() || query.length > 160 || /[\x00-\x1f]/.test(query))
    throw new Error('Use a short, single-line search term');
  return query.trim().toLowerCase();
}

export function documentCursor(cursor = 0) {
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('Invalid document cursor');
  return cursor;
}

/** Split large fields at UTF-16 offsets without splitting surrogate pairs.
 * Keep the original paragraph, page, line, slide or cell on every part. */
function* fragments(block: DocumentBlock) {
  const key = fields.find(
    (k) => typeof block[k] === 'string' && (block[k] as string).length > 4000,
  );
  if (!key) {
    yield block;
    return;
  }
  const value = block[key] as string;
  for (let start = 0; start < value.length;) {
    let end = Math.min(start + 4000, value.length);
    if (end < value.length && /[\ud800-\udbff]/.test(value[end - 1])) end--;
    yield {
      ...block,
      [key]: value.slice(start, end),
      fragment: { field: key, offset: start, length: value.length },
    };
    start = end;
  }
}

// Queries on long paragraphs should not return unrelated pages of text or
// miss a term straddling the normal 4000-character boundary. Use the original
// UTF-16 offsets, including when case folding would change a string's length.
function* matches(block: DocumentBlock, term?: RegExp) {
  if (!term) {
    yield* fragments(block);
    return;
  }
  if (block.kind === 'chartSeries') {
    if (
      [block.name, ...(block.labels as unknown[]), ...(block.values as unknown[])].some((value) => {
        term.lastIndex = 0;
        return value != null && term.test(String(value));
      })
    )
      yield block;
    return;
  }
  if (typeof block.text !== 'string') {
    if (
      fields.some((k) => {
        term.lastIndex = 0;
        return block[k] !== undefined && term.test(String(block[k]));
      })
    )
      yield* fragments(block);
    return;
  }
  const { text } = block;
  term.lastIndex = 0;
  let hit: RegExpExecArray | null;
  while ((hit = term.exec(text))) {
    if (text.length <= 760) {
      yield block;
      return;
    }
    let start = Math.max(0, hit.index - 180);
    let end = Math.min(text.length, term.lastIndex + 180);
    if (start && /[\udc00-\udfff]/.test(text[start])) start--;
    if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end++;
    yield {
      ...block,
      text: text.slice(start, end),
      fragment: { field: 'text', offset: start, length: text.length },
    };
    // Cover the entire next match even when it straddles the end of this excerpt.
    term.lastIndex = Math.max(term.lastIndex, end - hit[0].length + 1);
  }
}

export function* documentLines(text: string, page?: number) {
  let line = 0;
  for (const match of text.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    line++;
    if (match[1])
      yield { line, text: match[1], ...(page === undefined ? {} : { page, offset: match.index }) };
  }
}

export function documentPage(blocks: Iterable<DocumentBlock>, cursor = 0, query?: string) {
  documentCursor(cursor);
  const needle = documentQuery(query);
  const term = needle
    ? new RegExp(query!.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
    : undefined;
  const page: DocumentBlock[] = [];
  let seen = 0,
    total = 0,
    characters = 0,
    full = false;
  for (const block of blocks) {
    seen++;
    for (const fragment of matches(block, term)) {
      if (total++ < cursor || full) continue;
      const length = JSON.stringify(fragment).length;
      if (length > 12000) throw new Error('A document block is too large to send to the model');
      if (page.length >= 100 || characters + length > 12000) {
        full = true;
        continue;
      }
      page.push(fragment);
      characters += length;
    }
  }
  return {
    ...(needle ? { query: query!.trim(), sourceBlocks: seen } : {}),
    totalBlocks: total,
    blocks: page,
    nextCursor: cursor + page.length < total ? cursor + page.length : null,
  };
}

export function plainTextPage(bytes: Uint8Array, name: string, cursor = 0, query?: string) {
  documentCursor(cursor);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (query !== undefined) {
    return { name, ...documentPage(documentLines(text), cursor, query) };
  }
  let end = cursor + 12000;
  if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end--;
  return { name, text: text.slice(cursor, end), nextCursor: end < text.length ? end : null };
}
