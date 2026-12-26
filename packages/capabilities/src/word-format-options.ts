// These are the only layout properties Pi can write. The reader uses the
// same names and units, so an observed format can be passed back as a patch.
const points = { type: 'number', minimum: 0, maximum: 720 } as const;
const line = { ...points, minimum: 0.05 };
const font = { type: 'string', minLength: 1, maxLength: 64 } as const;
export const wordFormatOptions = {
  align: {
    type: 'string',
    enum: ['left', 'right', 'center', 'both', 'distribute', 'start', 'end'],
  },
  beforePt: points,
  afterPt: points,
  lineMultiple: { type: 'number', minimum: 0.5, maximum: 10 },
  lineExactPt: line,
  lineAtLeastPt: line,
  firstLinePt: points,
  firstLineChars: { type: 'number', minimum: 0, maximum: 100 },
  eastAsia: font,
  latin: font,
  sizePt: { type: 'number', minimum: 1, maximum: 400, multipleOf: 0.5 },
} as const;
export type WordFormat = {
  -readonly [
    K in keyof typeof wordFormatOptions
  ]?: (typeof wordFormatOptions)[K]['type'] extends 'string' ? string : number;
};
export type FormatKey = keyof WordFormat;
export type FormatRequest = {
  layoutId: string;
  groups: { paragraphs: number[]; set: WordFormat }[];
};
export const lines: FormatKey[] = ['lineMultiple', 'lineExactPt', 'lineAtLeastPt'];
export const indents: FormatKey[] = ['firstLinePt', 'firstLineChars'];
export const fonts: FormatKey[] = ['eastAsia', 'latin', 'sizePt'];
export const formatKeys = Object.keys(wordFormatOptions) as FormatKey[];
export function validProperty(k: FormatKey, value: unknown) {
  const option = wordFormatOptions[k];
  if (option.type === 'number')
    return (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= option.minimum &&
      value <= option.maximum &&
      (k !== 'sizePt' || Number.isInteger(value * 2))
    );
  if (typeof value !== 'string') return false;
  if ('enum' in option) return option.enum.some((name) => name === value);
  return (
    !!value && value.trim() === value && value.length <= 64 && !/[\p{C}<>\\/:*?"|]/u.test(value)
  );
}
