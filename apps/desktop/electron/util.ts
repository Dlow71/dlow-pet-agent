import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  writeFileSync,
  fsyncSync,
  closeSync,
  renameSync,
  unlinkSync,
  realpathSync,
} from 'node:fs';
import { dirname, resolve, relative, isAbsolute } from 'node:path';

export const uuid = randomUUID;
export const hash = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
export function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
export function id(value: unknown): string {
  assert(
    typeof value === 'string' &&
      /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value),
    'Invalid ID',
  );
  return value;
}
export function text(value: unknown, max = 200, label = 'Value'): string {
  assert(
    typeof value === 'string' && value.trim().length > 0 && [...value.trim()].length <= max,
    `${label} is required (1–${max} characters)`,
  );
  return value.trim();
}
export function privateDir(path: string) {
  if (existsSync(path)) {
    const s = lstatSync(path);
    assert(s.isDirectory() && !s.isSymbolicLink(), 'Unsafe application directory');
  } else mkdirSync(path, { recursive: true, mode: 0o700 });
}
export function atomicWrite(path: string, data: string | Uint8Array, beforeRename?: () => void) {
  privateDir(dirname(path));
  if (existsSync(path))
    assert(
      lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink(),
      'Unsafe application file',
    );
  const temporary = resolve(dirname(path), `.${uuid()}.tmp`);
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    beforeRename?.();
    renameSync(temporary, path);
  } catch (e) {
    unlinkSync(temporary);
    throw e;
  }
}
export function inside(root: string, path: string) {
  const resolved = realpathSync(path);
  const rel = relative(realpathSync(root), resolved);
  assert(
    rel !== '..' && !rel.startsWith(`..\\`) && !rel.startsWith('../') && !isAbsolute(rel),
    'Path escapes application directory',
  );
  assert(!lstatSync(path).isSymbolicLink(), 'Symbolic links are not allowed');
  return resolved;
}
export function modelUrl(value: unknown) {
  const base = text(value, 2048, 'Model base URL').replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new Error('Invalid model base URL');
  }
  assert(
    url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)),
    'Use HTTPS, or HTTP for a local model service',
  );
  assert(
    !url.username && !url.password && !url.search && !url.hash,
    'Model URL must not contain credentials, a query, or a fragment',
  );
  return url.pathname === '/' ? `${base}/v1` : base;
}
export function accountBase(base: string) {
  modelUrl(base);
  return new URL(base.trim()).toString().replace(/\/+$/, '');
}
export class Serial {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(action: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(action);
    this.tail = result.catch(() => {});
    return result;
  }
}
export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Operation failed');
