// Kept free of Node dependencies for the renderer worker.
const decoder = new TextDecoder('utf-8', { fatal: true });
/** Preserve every editing restriction, including settings we cannot decode. */
export function wordWriteRestricted(archive: Map<string, Uint8Array>) {
  const settings = archive.get('word/settings.xml');
  if (!settings) return false;
  try {
    return /\0|<(?:[\w.-]+:)?(?:documentProtection|writeProtection)\b/i.test(
      decoder.decode(settings),
    );
  } catch {
    return true;
  }
}
