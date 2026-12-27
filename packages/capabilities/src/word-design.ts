import { AlignmentType, BorderStyle, LineRuleType, type IStylesOptions } from 'docx';
import { designSpecs, type OfficeDesign } from '../../contracts/src/office-design';
import { officeFont } from './office-fonts';

// Sizes are half points; paragraph spacing is in twentieths of a point.
// These defaults apply only to newly authored documents.
export function wordDesign(design: OfficeDesign, entries = 0) {
  const compact = entries >= 28;
  // Fixed leading only for the compact contents list. Fallback CJK fonts
  // otherwise inflate each line and can strand a single entry on a new page.
  const contentsSpacing = compact
    ? { line: 311, after: 9, lineRule: LineRuleType.EXACT }
    : { line: 330, after: 24, lineRule: LineRuleType.AT_LEAST };
  const palette = designSpecs[design];
  const academic = design === 'academic';
  const journal = design === 'journal';
  const ink = academic ? '191919' : palette.ink;
  const body = design === 'brief' ? 23 : 24;
  function font(heading = false) {
    const serif = heading ? journal : design !== 'brief';
    const latin = academic && !heading ? 'Times New Roman' : officeFont(false, serif);
    return { ascii: latin, hAnsi: latin, eastAsia: officeFont(true, serif) };
  }
  const titleSize = academic ? 38 : journal ? 46 : 43;
  const titleAlignment = academic ? AlignmentType.CENTER : AlignmentType.LEFT;
  const headings = (academic ? [31, 27, 24] : journal ? [33, 28, 24] : [31, 26, 23]).map(
    (size, i) => ({
      run: {
        font: font(true),
        size,
        bold: true,
        color: i === 0 && !academic ? palette.accent : ink,
      },
      paragraph: {
        keepNext: true,
        keepLines: true,
        outlineLevel: i,
        spacing: {
          before: i === 0 ? 280 : 190,
          after: 110,
          line: i === 0 ? 442 : 388,
          lineRule: LineRuleType.AT_LEAST,
        },
      },
    }),
  );
  const title = {
    run: { font: font(true), size: titleSize, bold: true, color: ink },
    paragraph: {
      keepNext: true,
      keepLines: true,
      alignment: titleAlignment,
      spacing: { after: 310, line: titleSize * 14, lineRule: LineRuleType.AT_LEAST },
    },
  };
  const styles: IStylesOptions = {
    default: {
      document: {
        run: { font: font(), size: body, color: ink },
        paragraph: {
          spacing: { after: 125, line: 385, lineRule: LineRuleType.AT_LEAST },
        },
      },
      title,
      heading1: headings[0],
      heading2: headings[1],
      heading3: headings[2],
    },
    paragraphStyles: [
      ...[1, 2, 3].map((level) => ({
        id: 'TOC' + level,
        name: 'toc ' + level,
        basedOn: 'Normal',
        next: 'Normal',
        run: {
          font: font(level === 1),
          size: level === 1 ? 23 : 21,
          bold: level === 1,
          color: ink,
        },
        paragraph: {
          keepLines: true,
          indent: { left: (level - 1) * 380 },
          spacing: { ...contentsSpacing, before: level === 1 ? 48 : 0 },
        },
      })),
      {
        id: 'Subtitle',
        name: 'Subtitle',
        basedOn: 'Normal',
        next: 'Normal',
        run: { font: font(true), size: 25, color: palette.muted },
      },
      {
        id: 'Lead',
        name: 'Lead paragraph',
        basedOn: 'Normal',
        next: 'Normal',
        run: { font: font(), size: 27, color: ink },
      },
      {
        id: 'Caption',
        name: 'Caption',
        basedOn: 'Normal',
        next: 'Normal',
        run: { font: font(), size: 21, color: palette.muted },
      },
      {
        id: 'Bibliography',
        name: 'Bibliography',
        basedOn: 'Normal',
        next: 'Bibliography',
        run: { font: font(), size: 21, color: ink },
      },
    ],
  };
  return {
    academic,
    journal,
    body,
    ink,
    font,
    title,
    headings,
    styles,
    palette,
    border: (size: number) => ({
      style: size ? BorderStyle.SINGLE : BorderStyle.NONE,
      size,
      color: academic ? ink : palette.accent,
    }),
  };
}

// Test entire data columns, so their headings, blanks and negative values
// stay aligned. A year embedded in a prose label is not a numeric column.
export function numericColumn(values: string[]) {
  const data = values.filter((s) => s.trim() && !/^[—–-]$/.test(s.trim()));
  return (
    data.length > 0 &&
    data.every((s) => /^[+−-]?(?:\d+|\d{1,3}(?:[,，]\d{3})+)(?:\.\d+)?[%％]?$/.test(s.trim()))
  );
}
