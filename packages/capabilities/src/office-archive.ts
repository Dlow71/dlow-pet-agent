import type { WorksheetIndex, SheetCell } from './worksheet-check';
import * as yauzl from 'yauzl';

/** A Word file may allow reading but restrict editing. Leave every restriction intact. */
export function wordWriteRestricted(archive: Map<string, Uint8Array>) {
  const settings = archive.get('word/settings.xml');
  return (
    !!settings &&
    /<(?:[\w.-]+:)?(?:documentProtection|writeProtection)\b/i.test(
      Buffer.from(settings).toString('utf8'),
    )
  );
}

export async function readOfficeArchive(
  bytes: Uint8Array,
  desktop = false,
  sheets?: WorksheetIndex,
): Promise<Map<string, Uint8Array>> {
  const limit = desktop ? 24 : 8;
  const maxPart = limit * 1024 * 1024;
  const maxExpanded = (desktop ? 96 : 64) * 1024 * 1024;
  if (bytes.length === 0 || bytes.length > maxPart)
    throw new Error(`Office files must be no larger than ${limit} MiB`);
  const zip = await yauzl.fromBufferPromise(Buffer.from(bytes), {
    lazyEntries: true,
    validateEntrySizes: true,
    strictFileNames: true,
  });
  const parts = new Map<string, Uint8Array>();
  let cells = 0;
  let total = 0,
    count = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      if (++count > 2000) throw new Error('Office archive contains too many entries');
      const name = entry.fileName;
      if (
        name.startsWith('/') ||
        name.includes('\\') ||
        name.split('/').includes('..') ||
        name.includes('\0') ||
        parts.has(name)
      )
        throw new Error('Unsafe or duplicate archive entry');
      if (entry.isEncrypted()) throw new Error('Encrypted Office files are not supported');
      if (entry.uncompressedSize > maxPart)
        throw new Error('An Office XML or media part is too large');
      if (name.endsWith('/')) continue;
      if (/vbaProject\.bin$/i.test(name)) throw new Error('Macro-enabled files are not supported');
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream) {
        const buffer = Buffer.from(chunk);
        size += buffer.length;
        total += buffer.length;
        if (size > maxPart || total > maxExpanded) {
          stream.destroy();
          throw new Error('Office archive expands beyond its size limit');
        }
        chunks.push(buffer);
      }
      const data = Buffer.concat(chunks);
      if (/^xl\/worksheets\/[^/]+\.xml$/i.test(name)) {
        const { validateWorksheet } = await import('./worksheet-check');
        if (sheets) {
          const records: SheetCell[] = [];
          validateWorksheet(data, (cell) => {
            if (++cells > 20000)
              throw new Error('Workbook contains more than 20000 populated cells');
            records.push(cell);
          });
          sheets.set(name, records);
        } else validateWorksheet(data);
      }
      parts.set(name, data);
    }
  } finally {
    zip.close();
  }
  const types = parts.get('[Content_Types].xml');
  if (!types || /macroEnabled/i.test(Buffer.from(types).toString('utf8')))
    throw new Error('Use a standard DOCX, XLSX or PPTX file without macros');
  return parts;
}
