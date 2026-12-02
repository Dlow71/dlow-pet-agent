import { gunzipSync, gzipSync } from 'node:zlib';
import { createHash, timingSafeEqual } from 'node:crypto';

export const ARCHIVE_LIMITS = { compressed: 20 * 1024 * 1024, expanded: 50 * 1024 * 1024, files: 2000 };
function requireValue(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
export function safePackagePath(path: string) {
  path = path.replace(/\/$/, '');
  requireValue(path && !/[\0\\:<>"|?*]/.test(path) && !path.startsWith('/') && !path.split('/').some(p => !p || p === '..' || p === '.') && !/^[a-z]:/i.test(path), 'Unsafe package path');
  requireValue(!path.split('/').some(p => /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p) || /[. ]$/.test(p)), 'Unsafe package path');
  return path.replace(/\/$/, '');
}
export function verifyPackageDigest(bytes: Buffer, digest?: { sha256?: string; integrity?: string }) {
  requireValue(digest?.sha256 || digest?.integrity, 'Package checksum is required');
  if (digest.sha256) {
    requireValue(/^[a-f\d]{64}$/i.test(digest.sha256), 'Invalid package checksum');
    requireValue(timingSafeEqual(createHash('sha256').update(bytes).digest(), Buffer.from(digest.sha256, 'hex')), 'Package checksum mismatch');
  }
  if (digest.integrity) {
    const match = /^sha512-([A-Za-z\d+/]+={0,2})$/.exec(digest.integrity);
    const expected = match ? Buffer.from(match[1], 'base64') : Buffer.alloc(0);
    requireValue(expected.length === 64 && timingSafeEqual(createHash('sha512').update(bytes).digest(), expected), 'Package checksum mismatch');
  }
}
function textField(header: Buffer, from: number, size: number) {
  const field = header.subarray(from, from + size);
  const end = field.indexOf(0);
  if (end >= 0) requireValue(field.subarray(end).every(byte => byte === 0), 'Invalid package archive header');
  return field.subarray(0, end < 0 ? size : end).toString('utf8');
}
function octal(header: Buffer, from: number, length: number) {
  const value = header.subarray(from, from + length).toString('ascii').replace(/\0.*$/, '').trim();
  requireValue(/^[0-7]*$/.test(value), 'Invalid package archive size');
  const number = parseInt(value || '0', 8); requireValue(Number.isSafeInteger(number), 'Invalid package archive size'); return number;
}
function paxFields(bytes: Buffer): Record<string, string> {
  const fields: Record<string, string> = {}; let offset = 0;
  while (offset < bytes.length) {
    const space = bytes.indexOf(32, offset); requireValue(space > offset, 'Invalid package PAX header');
    const size = Number(bytes.subarray(offset, space).toString()); requireValue(Number.isSafeInteger(size) && size > space - offset + 2 && offset + size <= bytes.length, 'Invalid package PAX header');
    const value = bytes.subarray(space + 1, offset + size - 1).toString('utf8'); const equal = value.indexOf('='); requireValue(equal > 0, 'Invalid package PAX header');
    fields[value.slice(0, equal)] = value.slice(equal + 1); offset += size;
  }
  return fields;
}
/** Bounded pure-JS tar decoding. Nothing is written before every entry is validated. */
export function readPackageArchive(bytes: Buffer): Map<string, Buffer> {
  requireValue(bytes.length <= ARCHIVE_LIMITS.compressed, 'Package exceeds compressed size limit');
  let tar: Buffer;
  try { tar = gunzipSync(bytes, { maxOutputLength: ARCHIVE_LIMITS.expanded + ARCHIVE_LIMITS.files * 1024 + 2048 }); }
  catch { throw new Error('Invalid or oversized package archive'); }
  const files = new Map<string, Buffer>(), names = new Set<string>();
  let offset = 0, total = 0, entries = 0, ended = false; let pax: Record<string, string> = {};
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512); offset += 512;
    if (header.every(byte => byte === 0)) { requireValue(tar.length - offset >= 512 && tar.subarray(offset).every(byte => byte === 0), 'Invalid package archive trailer'); ended = true; break; }
    requireValue(++entries <= ARCHIVE_LIMITS.files, 'Package exceeds file count limit');
    const checksum = octal(header, 148, 8);
    let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : header[i];
    requireValue(sum === checksum, 'Invalid package archive checksum');
    const size = octal(header, 124, 12); requireValue(size <= ARCHIVE_LIMITS.expanded && offset + size <= tar.length, 'Package exceeds expanded size limit');
    const data = tar.subarray(offset, offset + size); offset += Math.ceil(size / 512) * 512;
    const kind = String.fromCharCode(header[156]);
    const base = textField(header, 0, 100), prefix = textField(header, 345, 155);
    const rawPath = prefix ? `${prefix}/${base}` : base;
    // Even metadata entries must not smuggle unsafe names.
    safePackagePath(rawPath.replace(/\/$/, ''));
    if (kind === 'x') { requireValue(size < 65536, 'Invalid package PAX header'); pax = paxFields(data); requireValue(!pax.linkpath && !pax.size, 'Unsupported package metadata'); continue; }
    requireValue(kind === '0' || kind === '\0' || kind === '5', 'Package links and special files are forbidden');
    const name = safePackagePath((pax.path ?? rawPath).replace(/\/$/, '')); pax = {};
    requireValue(name === 'package' || name.startsWith('package/'), 'Package archive must use package/ root');
    const path = name.slice(8); if (!path) continue;
    const key = path.toLowerCase(); requireValue(!names.has(key), 'Duplicate package path'); names.add(key);
    if (kind === '5') { requireValue(size === 0, 'Invalid package directory'); continue; }
    total += size; requireValue(total <= ARCHIVE_LIMITS.expanded, 'Package exceeds expanded size limit');
    files.set(path, Buffer.from(data));
  }
  requireValue(ended && !Object.keys(pax).length && offset <= tar.length && files.has('package.json'), 'Package manifest is missing or archive is truncated');
  return files;
}
/** Used by our reproducible offline bundle build and negative archive fixtures. */
export function createPackageArchive(files: Map<string, Buffer>) {
  const chunks: Buffer[] = [];
  const writeNumber = (header: Buffer, value: number, offset: number, length: number) => header.write(value.toString(8).padStart(length - 1, '0') + '\0', offset, length, 'ascii');
  for (const [path, bytes] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const name = `package/${safePackagePath(path)}`; requireValue(Buffer.byteLength(name) <= 100, 'Package path is too long');
    const header = Buffer.alloc(512); header.write(name); writeNumber(header, 0o644, 100, 8); writeNumber(header, 0, 108, 8); writeNumber(header, 0, 116, 8); writeNumber(header, bytes.length, 124, 12); writeNumber(header, 0, 136, 12);
    header.fill(32, 148, 156); header[156] = 48; header.write('ustar\0', 257); header.write('00', 263);
    writeNumber(header, header.reduce((sum, b) => sum + b, 0), 148, 8);
    chunks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]), { level: 9 });
}
