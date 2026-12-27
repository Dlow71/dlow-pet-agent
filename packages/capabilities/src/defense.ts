import { defenseCopy, defensePlan, type DefenseSlide } from '../../contracts/src/defense';
import { chartFromRows } from '../../contracts/src/slide-chart';
import { defenseTables, type PlacedTable } from '../../contracts/src/slide-table';
import { defensePictures, type PlacedPicture } from '../../contracts/src/defense-pictures';
import type { OfficeDesign } from '../../contracts/src/office-design';
import { createPresentation } from './presentation-builder';

export async function createDefense(
  slides: DefenseSlide[],
  labels: string[],
  zh: boolean,
  design?: OfficeDesign,
  attachments?: PlacedPicture[],
  data?: PlacedTable[],
) {
  if (
    !Array.isArray(labels) ||
    labels.length > 80 ||
    !labels.every(
      (x) => typeof x === 'string' && x.trim() && x.length <= 300 && !/[\x00-\x1f]/.test(x),
    )
  )
    throw new Error('Invalid slide outline');
  const plan = defensePlan(slides, labels.length);
  const pictures = new Map(
    defensePictures(attachments, plan.length).map((pic) => [String(pic.index), pic]),
  );
  const tables = new Map(defenseTables(data, plan.length).map((t) => [t.index, t]));
  const pages = plan.map((page, i) => {
    const table = tables.get(i);
    const picture = pictures.get(String(i));
    if (table && (picture || page.points.length || (page.layout && page.layout !== 'auto')))
      throw new Error('Invalid slide tables');
    const chart = table?.chart ? chartFromRows(table.rows, table.chart).chart : undefined;
    if (table?.chart && !chart) throw new Error('Invalid slide tables');
    return {
      chart,
      table: chart ? undefined : table,
      ...(picture ? { imageAssetId: String(i), alt: picture.alt } : {}),
      ...defenseCopy(page, zh),
      notes: [
        ...(page.notes ? [page.notes, ''] : []),
        zh ? '对应资料' : 'Sources',
        ...page.sources.map((n) => '[' + n + '] ' + labels[n - 1]),
        ...(picture?.source ? [(zh ? '插图来源　' : 'Figure source · ') + picture.source] : []),
        ...(table
          ? [
              (chart
                ? zh
                  ? '图表数据　'
                  : 'Chart data · '
                : zh
                  ? '表格来源　'
                  : 'Table source · ') + table.source,
            ]
          : []),
      ].join('\n'),
    };
  });
  return createPresentation(
    plan[0].title,
    pages,
    async (id) => {
      const image = pictures.get(id);
      if (!image) throw new Error('Invalid slide pictures');
      return { extension: image.type, bytes: Buffer.from(image.data, 'base64') };
    },
    design,
  );
}
