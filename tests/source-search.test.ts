import { expect, test } from 'bun:test';
import { searchSources, type ReferenceFile } from '../apps/desktop/src/office/source-search';
import { SourceCache } from '../apps/desktop/src/office/source-cache';
import { sourceId } from '../apps/desktop/src/office/source-list';
import type { Piece } from '../apps/desktop/src/office/document';
import type { OfficeSource } from '../packages/contracts/src/office';

const item = (name: string) => {
  const source = { workspaceId: 'research', path: name };
  return { source, id: sourceId(source), name, pinned: false };
};
const sample = (name: string, expanded?: number) => ({
  name,
  versions: [],
  base: name + '-v1',
  bytes: new Uint8Array(5),
  expanded,
});
const piece = (name: string): Piece => ({
  at: { kind: 'reference' },
  readOnly: true,
  text: name,
  key: name,
  label: 'L1',
});
function setup(names: string[]) {
  const abort = new AbortController();
  const options: Parameters<typeof searchSources>[0] = {
    files: names.map(item),
    cache: new SourceCache(),
    term: '',
    linkFeedback: true,
    signal: abort.signal,
    parallel: true,
    progress: () => {},
    t: (key) => key,
    read: async (s) => sample('path' in s ? s.path : '', 50),
    index: async (file) => ({ pieces: [piece(file.name)] }),
  };
  return { abort, options };
}
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { open, wait };
}

test('two small source workers may finish out of order without changing excerpt order, labels or limits', async () => {
  const { options } = setup(['one.pdf', 'two.xlsx', 'three.pptx']);
  const first = gate(),
    second = gate();
  const started: string[] = [];
  options.index = async (file) => {
    started.push(file.name);
    if (file.name === 'one.pdf') await first.wait;
    if (file.name === 'two.xlsx') second.open();
    return { pieces: Array.from({ length: 32 }, (_, i) => piece(file.name + i)) };
  };
  const run = searchSources(options);
  await second.wait;
  expect(started).toEqual(['one.pdf', 'two.xlsx']);
  first.open();
  const data = await run;
  expect(data?.found).toHaveLength(90);
  expect(data?.found.filter((_, i) => i % 30 === 0).map((p) => p.text)).toEqual([
    'one.pdf0',
    'two.xlsx0',
    'three.pptx0',
  ]);
  expect(data?.failed.map((warning) => warning.split(' · ')[0])).toEqual(started);
  expect(data?.found[0].key).toBe(options.files[0].id + '-one.pdf-v1-one.pdf0');
  expect(data?.found.every((p) => !p.editable)).toBe(true);
});

test('heavy and unmeasured archives are parsed alone, and small machines use one worker', async () => {
  for (const [parallel, expanded] of [
    [true, 9 * 1024 * 1024],
    [true, undefined],
    [false, 20],
  ] as const) {
    const { options } = setup(['one.pdf', 'two.xlsx', 'three.docx']);
    const started: string[] = [];
    const done: string[] = [];
    let active = 0,
      peak = 0;
    options.parallel = parallel;
    options.read = async (s: OfficeSource): Promise<ReferenceFile> =>
      sample('path' in s ? s.path : '', 'path' in s && s.path === 'two.xlsx' ? expanded : 40);
    options.index = async (file) => {
      started.push(file.name);
      peak = Math.max(peak, ++active);
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
      active--;
      done.push(file.name);
      return { pieces: [piece(file.name)] };
    };
    await searchSources(options);
    expect(peak).toBe(1);
    expect(started).toEqual(['one.pdf', 'two.xlsx', 'three.docx']);
    expect(done).toEqual(started);
  }
});

test('stopping while waiting for the second host read drops outstanding hits, starts no more reads and cannot repopulate the cache', async () => {
  const { options, abort } = setup(['one.pdf', 'two.xlsx', 'three.pptx']);
  const first = gate(),
    second = gate(),
    reply = gate();
  let reads = 0,
    parses = 0;
  options.read = async (s) => {
    if (++reads === 2) {
      second.open();
      await reply.wait;
    }
    return sample('path' in s ? s.path : '', 80);
  };
  options.index = async (file) => {
    parses++;
    await first.wait;
    return { pieces: [piece(file.name)] };
  };
  const run = searchSources(options);
  await second.wait;
  abort.abort();
  reply.open();
  first.open();
  expect(await run).toBeUndefined();
  expect([reads, parses]).toEqual([2, 1]);
  expect(options.cache.get(JSON.stringify(options.files[0].source))).toBeUndefined();
});

test('source revalidation is mandatory even on warm hits. A failed source does not hide its neighbors', async () => {
  const { options } = setup(['one.pdf', 'two.xlsx', 'three.pptx']);
  const bases: (string | undefined)[] = [];
  let warm = false;
  options.read = async (s, base) => {
    bases.push(base);
    const name = 'path' in s ? s.path : '';
    if (name === 'two.xlsx') throw Error('Unavailable');
    if (warm && name === 'one.pdf') return { unchanged: true, base: name + '-v1' };
    return { ...sample(name, 12), base: name + (warm ? '-v2' : '-v1') };
  };
  let parsed = 0;
  options.index = async (file) => {
    parsed++;
    return { pieces: [piece(file.base)] };
  };
  expect((await searchSources(options))?.found.map((r) => r.text)).toEqual([
    'one.pdf-v1',
    'three.pptx-v1',
  ]);
  warm = true;
  const next = await searchSources(options);
  expect(next?.found.map((r) => r.text)).toEqual(['one.pdf-v1', 'three.pptx-v2']);
  expect(next?.failed).toEqual(['two.xlsx · Unavailable']);
  expect(next?.updated).toEqual(['three.pptx']);
  expect(bases).toEqual([
    undefined,
    undefined,
    undefined,
    'one.pdf-v1',
    undefined,
    'three.pptx-v1',
  ]);
  expect(parsed).toBe(3);
});

test('a faster worker can take another small source without waiting for a slow sibling', async () => {
  const { options } = setup(['slow.pdf', 'first.xlsx', 'next.pptx', 'last.docx']);
  const slow = gate(),
    all = gate();
  let active = 0,
    peak = 0;
  options.index = async (file) => {
    peak = Math.max(peak, ++active);
    if (file.name === 'slow.pdf') await slow.wait;
    if (file.name === 'last.docx') all.open();
    active--;
    return { pieces: [piece(file.name)] };
  };
  const task = searchSources(options);
  await all.wait;
  expect(peak).toBe(2);
  slow.open();
  expect((await task)?.found.map((row) => row.text)).toEqual(options.files.map((f) => f.name));
});
