import { defensePlan, type DefenseSlide } from '../../contracts/src/defense';
import { readOffice, readOfficeArchive } from './office';

export async function createDefense(slides: DefenseSlide[], labels: string[], zh: boolean) {
  if (
    !Array.isArray(labels) ||
    labels.length > 80 ||
    !labels.every(
      (x) => typeof x === 'string' && x.trim() && x.length <= 300 && !/[\x00-\x1f]/.test(x),
    )
  )
    throw new Error('Invalid slide outline');
  const plan = defensePlan(slides, labels.length);
  const { default: PptxGenJS } = await import('pptxgenjs');
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  deck.author = 'Waven';
  deck.title = plan[0].title;
  const fontFace = zh ? 'Microsoft YaHei' : 'Aptos';
  const num = (n: number) => String(n).padStart(2, '0');
  const units = (s: string) =>
    Array.from(s).reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 1 : 0.56), 0);
  const heading = zh ? '毕业答辩' : 'THESIS DEFENSE';
  for (const [i, page] of plan.entries()) {
    const slide = deck.addSlide();
    const dark = i === 0;
    const ink = dark ? 'F1FAFF' : '12344C',
      accent = dark ? '72E8D7' : '087572',
      muted = dark ? 'B3D7E4' : '527186';
    slide.background = { color: dark ? '082C40' : 'F8FAFC' };
    const text = (
      s: string,
      x: number,
      y: number,
      w: number,
      h: number,
      size: number,
      color: string,
      bold = false,
    ) => {
      slide.addText(s, {
        x,
        y,
        w,
        h,
        fontFace,
        fontSize: size,
        bold,
        color,
        margin: 0,
        fit: 'shrink',
        valign: 'middle',
        paraSpaceAfter: 0,
      });
    };
    text(heading, 0.86, 0.39, 6, 0.4, 13, accent, true);
    text(num(i + 1) + '   /   ' + num(plan.length), 11.42, 0.39, 1.3, 0.4, 13, muted);
    slide.addShape(deck.ShapeType.line, {
      x: 0.86,
      y: 0.99,
      w: 11.61,
      h: 0,
      line: { color: accent, width: 1.35 },
    });
    const titleSize = units(page.title) > 43 ? 25 : units(page.title) > 26 ? 30 : 34;
    text(page.title, 0.84, 1.2, 11.62, 1.2, titleSize, ink, true);
    if (i % 3 === 1) {
      // Two columns for comparison and method slides.
      text(page.takeaway, 0.88, 2.54, 4.85, 3.7, units(page.takeaway) > 72 ? 18 : 22, accent, true);
      slide.addShape(deck.ShapeType.line, {
        x: 6.03,
        y: 2.74,
        w: 0,
        h: 3.36,
        line: { color: 'C0D7DF', width: 1 },
      });
      page.points.forEach((s, j) => {
        const h = 3.8 / page.points.length,
          y = 2.48 + j * h;
        text(num(j + 1), 6.42, y, 0.48, h, 13, accent, true);
        text(s, 7.02, y, 5.38, h, units(s) > 46 ? 14 : 17, ink);
      });
    } else {
      text(
        page.takeaway,
        0.87,
        2.56,
        11.47,
        1.08,
        units(page.takeaway) > 69 ? 17 : 21,
        accent,
        true,
      );
      page.points.forEach((s, j) => {
        const h = 2.88 / page.points.length,
          y = 3.74 + j * h;
        text(num(j + 1), 0.88, y, 0.65, h, 14, accent, true);
        text(s, 1.62, y, 10.77, h, units(s) > 53 ? 16 : 19, ink);
      });
    }
    text(
      (zh ? '资料索引  ' : 'SOURCE INDEX  ') + page.sources.map((n) => '[' + n + ']').join('  '),
      0.87,
      6.9,
      11.5,
      0.28,
      11,
      muted,
    );
    slide.addNotes(
      [
        page.notes,
        '',
        zh ? '对应资料' : 'Sources',
        ...page.sources.map((n) => '[' + n + '] ' + labels[n - 1]),
      ].join('\n'),
    );
  }
  const bytes = new Uint8Array(
    (await deck.write({ outputType: 'arraybuffer', compression: true })) as ArrayBuffer,
  );
  const blocks: { text: string; slide: number }[] = [];
  let cursor: number | null = 0;
  do {
    const result = await readOffice(bytes, cursor);
    blocks.push(...(result.blocks as typeof blocks));
    cursor = result.nextCursor as number | null;
  } while (cursor !== null);
  const parts = await readOfficeArchive(bytes);
  for (const [i, s] of plan.entries()) {
    const content = blocks.filter((b) => b.slide === i + 1).map((b) => b.text);
    if (
      ![s.title, s.takeaway, ...s.points].every((text) => content.includes(text)) ||
      !parts.has('ppt/notesSlides/notesSlide' + (i + 1) + '.xml')
    )
      throw new Error('File verification failed');
  }
  return bytes;
}
