import { expect, test } from 'bun:test';
import { zipSync } from 'fflate';
import {
  createOffice,
  editOffice,
  readOffice,
  readOfficeArchive,
  type ReviewCache,
} from './office';

const create = () =>
  createOffice({
    format: 'pptx',
    title: 'Seminar',
    slides: [
      { title: 'Panel 1', bullets: ['150'], notes: 'Café A&B <data>\nSource.pdf · P12 · 150' },
      { title: 'Panel 2', bullets: ['150'], notes: 'Keep me private' },
    ],
  });
const includeNotes = { includeNotes: true };
const notesOf = async (bytes: Uint8Array) =>
  ((await readOffice(bytes, 0, undefined, includeNotes)).blocks as any[]).filter(
    (b) => b.kind === 'speakerNote',
  );

test('speaker notes are opt-in, queryable, kept out of normal reads and distinct from slide numbers', async () => {
  const bytes = await create();
  const cache: ReviewCache = {};
  const read = async (opt = {}) => (await readOffice(bytes, 0, cache, opt)).blocks as any[];
  expect(JSON.stringify(await read())).not.toContain('private');
  const notes = (await read(includeNotes)).filter((b) => b.kind === 'speakerNote');
  expect(notes.length).toBe(2);
  expect(notes[0].text).toContain('A&B <data>');
  expect(notes[1]).toMatchObject({
    slide: 2,
    text: 'Keep me private',
    part: 'ppt/notesSlides/notesSlide2.xml',
  });
  expect(await read({ ...includeNotes, query: 'source.pdf' })).toEqual([notes[0]]);
  expect(await read({ query: 'source.pdf' })).toEqual([]);
});

test('speaker notes follow relationships and actual presentation order after a reordering', async () => {
  const parts = await readOfficeArchive(await create());
  const name = 'ppt/presentation.xml';
  const xml = Buffer.from(parts.get(name)!).toString();
  const slides = xml.match(/<p:sldId [^>]*\/>/g)!;
  expect(slides).toHaveLength(2);
  parts.set(name, Buffer.from(xml.replace(slides.join(''), slides.reverse().join(''))));
  const first = 'ppt/slides/slide2.xml';
  parts.set(
    first,
    Buffer.from(Buffer.from(parts.get(first)!).toString().replace('<p:sld ', '<p:sld show="0" ')),
  );
  const notes = await notesOf(zipSync(Object.fromEntries(parts)));
  expect(notes[0]).toMatchObject({ slide: 1, hidden: true, text: 'Keep me private' });
  expect(notes[1].slide).toBe(2);
  const rel = 'ppt/slides/_rels/slide1.xml.rels';
  parts.set(
    rel,
    Buffer.from(
      Buffer.from(parts.get(rel)!)
        .toString()
        .replace(
          'Target="../notesSlides/notesSlide1.xml"',
          'TargetMode="External" Target="https://example.invalid/file.xml"',
        ),
    ),
  );
  const external = zipSync(Object.fromEntries(parts));
  expect((await readOffice(external)).type).toBe('pptx');
  await expect(notesOf(external)).rejects.toThrow('speaker notes relationship');
});

test('global edits affect slide text only and an explicit note edit leaves slides and other notes byte-identical', async () => {
  const bytes = await create();
  const note = (await notesOf(bytes))[0];
  const edit = { find: '150', replace: '152' };
  const global = await editOffice(bytes, { replacements: [{ ...edit, all: true }] });
  expect(global.changes).toBe(2);
  expect((await notesOf(global.bytes))[0].text).toContain('150');
  await expect(editOffice(bytes, { replacements: [{ ...edit, part: note.part }] })).rejects.toThrow(
    'part and paragraph',
  );
  const revised = await editOffice(bytes, {
    replacements: [{ ...edit, part: note.part, paragraph: note.paragraph }],
  });
  expect((await notesOf(revised.bytes))[0].text).toContain('152');
  const before = await readOfficeArchive(bytes),
    after = await readOfficeArchive(revised.bytes);
  for (const [path, data] of before) if (path !== note.part) expect(after.get(path)).toEqual(data);
  expect((await readOffice(revised.bytes)).blocks).toEqual((await readOffice(bytes)).blocks);
});

test('editable charts agree with embedded Excel values, survive slide title edits and expose searchable cached data', async () => {
  const { verifyPresentation } = await import('./presentation-builder');
  const pages = (['line', 'column', 'bar'] as const).map((kind) => ({
    title: 'Results ' + kind,
    takeaway: 'Change by group',
    bullets: ['Keep the unit in visits'],
    chart: {
      kind,
      labels: ['前期', '后期'],
      series: [
        { name: 'A&B', values: [1.25, -3] },
        { name: '对照', values: [0, 150] },
      ],
    },
    notes: '来源 · 样本.xlsx!A1:C3',
  }));
  const bytes = await createOffice({ format: 'pptx', title: 'Pilot', slides: pages });
  const data = (await readOffice(bytes, 0, undefined, { query: '对照' })).blocks as any[];
  expect(data.map((s) => s.chart)).toEqual(['line', 'column', 'bar']);
  for (const s of data)
    expect(s).toMatchObject({
      values: [0, 150],
      name: '对照',
      labels: ['前期', '后期'],
      kind: 'chartSeries',
    });
  const hit = await readOffice(bytes, 0, undefined, { query: '-3' });
  expect(hit.totalBlocks).toBe(3);
  const edited = await editOffice(bytes, {
    replacements: [{ find: 'Results line', replace: 'Updated' }],
  });
  await verifyPresentation(
    edited.bytes,
    pages.map((p, i) => (i ? p : { ...p, title: 'Updated' })),
  );
  const parts = await readOfficeArchive(bytes);
  const path = [...parts.keys()].find((p) => p.endsWith('.xlsx'))!;
  const book = await readOfficeArchive(parts.get(path)!);
  const sheet = 'xl/worksheets/sheet1.xml';
  const xml = Buffer.from(book.get(sheet)!).toString();
  expect(xml).toContain('<v>150</v>');
  book.set(sheet, Buffer.from(xml.replace('<v>150</v>', '<v>151</v>')));
  parts.set(path, zipSync(Object.fromEntries(book)));
  await expect(verifyPresentation(zipSync(Object.fromEntries(parts)), pages)).rejects.toThrow(
    'verification',
  );
  const plot = 'ppt/charts/chart1.xml';
  parts.set(
    plot,
    Buffer.from(
      Buffer.from(parts.get(plot)!)
        .toString()
        .replace(/<c:pt idx="1">\s*<c:v>150<\/c:v>\s*<\/c:pt>/, ''),
    ),
  );
  const withGap = await readOffice(zipSync(Object.fromEntries(parts)), 0, undefined, {
    query: '对照',
  });
  expect((withGap.blocks as any[])[0].values).toEqual([0, null]);
}, 20000);

test('bad chart dimensions and nonfinite values cannot be silently rescaled or filled', async () => {
  for (const values of [[1], [NaN, 5], [0, Infinity]]) {
    await expect(
      createOffice({
        format: 'pptx',
        title: 'x',
        slides: [
          {
            title: 'a',
            bullets: [],
            chart: { kind: 'column', labels: ['a', 'b'], series: [{ name: 'v', values }] },
          },
        ],
      }),
    ).rejects.toThrow('one finite value');
  }
});
