// A slide attachment is a separate user action. The model's outline and
// every subsequent text-only revision have no slot for image data or URLs.
export type SlidePicture = { type: 'png' | 'jpeg'; data: string; alt: string };
export type PlacedPicture = SlidePicture & { index: number; source?: string };
// Base64 length. Leaves space for Office parts and the desktop IPC envelope.
export const pictureBudget = 8 * 1024 * 1024;
export const pictureLimit = 2 * 1024 * 1024;
export function defensePictures(value: unknown, slides: number): PlacedPicture[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > 12 ||
    !Number.isInteger(slides) ||
    slides < 1 ||
    slides > 12
  )
    throw new Error('Invalid slide pictures');
  const seen = new Set<number>();
  let size = 0;
  return value.map((item) => {
    if (!item || typeof item !== 'object') throw new Error('Invalid slide pictures');
    const { type, index, data, alt, source } = item as PlacedPicture;
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= slides ||
      seen.has(index) ||
      (type !== 'png' && type !== 'jpeg') ||
      typeof data !== 'string' ||
      data.length < 32 ||
      data.length > pictureLimit ||
      (size += data.length) > pictureBudget ||
      data.length % 4 !== 0 ||
      !/^[a-zA-Z0-9+/]+={0,2}$/.test(data) ||
      (source !== undefined &&
        (typeof source !== 'string' ||
          !source.trim() ||
          source.length > 520 ||
          /[\p{Cc}\u2028\u2029\uFFFE\uFFFF\p{Cs}]/u.test(source))) ||
      typeof alt !== 'string' ||
      alt.length > 240 ||
      /[\p{Cc}\uFFFE\uFFFF\p{Cs}]/u.test(alt)
    )
      throw new Error('Invalid slide pictures');
    seen.add(index);
    return { index, type, data, alt, ...(source ? { source } : {}) };
  });
}
