import { readFileSync, lstatSync, existsSync } from 'node:fs';
import { join, extname, basename } from 'node:path';
import type { Asset } from '../../../packages/contracts/src/index';
import { Store } from './store';
import { assert, atomicWrite, hash, id, inside, privateDir, uuid } from './util';
export const MAX_BYTES = 8 * 1024 * 1024;
export const mime = (ext: string): string | null =>
  ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' })[ext] ?? null;
const columns =
  'id,session_id AS sessionId,name,kind,extension,size,created_at AS createdAt,extracted_text AS extractedText';
export class Vault {
  readonly root: string;
  constructor(readonly store: Store) {
    this.root = join(store.dataDir, 'files');
    privateDir(this.root);
  }
  get(asset: string): Asset {
    const r = this.store.one(`SELECT ${columns} FROM assets WHERE id=?`, id(asset));
    assert(r, 'File is not registered in this application');
    return r as Asset;
  }
  list(): Asset[] {
    return this.store.all(
      `SELECT ${columns} FROM assets ORDER BY created_at DESC LIMIT 200`,
    ) as Asset[];
  }
  create(
    session: string,
    name: string,
    kind: Asset['kind'],
    bytes: Buffer,
    operation: string | null = null,
    extracted: string | null = null,
  ): Asset {
    this.store.requireSession(session);
    if (operation) {
      const p = this.store.one('SELECT id,session_id FROM assets WHERE operation_id=?', operation);
      if (p) {
        assert(p.session_id === session, 'Operation belongs to another conversation');
        return this.get(p.id);
      }
    }
    assert(bytes.length > 0 && bytes.length <= MAX_BYTES, 'Files must contain 1 byte to 8 MiB');
    assert(
      name.length > 0 &&
        [...name].length <= 160 &&
        !/[\\/:\x00-\x1f]/.test(name) &&
        !/[. ]$/.test(name) &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name),
      'Use a plain file name without a path',
    );
    const extension = extname(name).slice(1).toLowerCase();
    assert(
      ['txt', 'md', 'csv', 'json', 'docx', 'xlsx', 'pptx', 'png', 'jpg', 'jpeg', 'webp'].includes(
        extension,
      ) ||
        (kind === 'artifact' && extension === 'gif'),
      'Unsupported file type',
    );
    const starts = (v: number[] | string) =>
      bytes.subarray(0, Buffer.from(v as any).length).equals(Buffer.from(v as any));
    if (['docx', 'xlsx', 'pptx'].includes(extension))
      assert(starts([80, 75, 3, 4]), 'Invalid Office Open XML file');
    if (extension === 'gif') assert(starts('GIF87a') || starts('GIF89a'), 'Invalid GIF image');
    if (extension === 'png') assert(starts([137, 80, 78, 71, 13, 10, 26, 10]), 'Invalid PNG image');
    if (['jpg', 'jpeg'].includes(extension)) assert(starts([255, 216, 255]), 'Invalid JPEG image');
    if (extension === 'webp')
      assert(starts('RIFF') && bytes.subarray(8, 12).toString() === 'WEBP', 'Invalid WebP image');
    const asset: Asset = {
      id: uuid(),
      sessionId: session,
      name,
      kind,
      extension,
      size: bytes.length,
      createdAt: Date.now(),
      extractedText: extracted ?? undefined,
    };
    const path = join(this.root, asset.id, name);
    atomicWrite(path, bytes);
    this.store.run(
      'INSERT INTO assets VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      asset.id,
      session,
      name,
      kind,
      extension,
      path,
      bytes.length,
      hash(bytes),
      asset.createdAt,
      operation,
      extracted,
    );
    return asset;
  }
  import(session: string, path: string) {
    const s = lstatSync(path);
    assert(
      s.isFile() && !s.isSymbolicLink() && s.size <= MAX_BYTES,
      'Select a regular file up to 8 MiB',
    );
    return this.create(session, basename(path), 'attachment', readFileSync(path));
  }
  path(asset: string) {
    const r = this.store.one('SELECT path,size,sha256 FROM assets WHERE id=?', id(asset));
    assert(r && existsSync(r.path), 'File is missing');
    const path = inside(this.root, r.path);
    const s = lstatSync(path);
    assert(s.isFile() && s.size <= MAX_BYTES && s.size === r.size, 'File changed after import');
    const bytes = readFileSync(path);
    assert(hash(bytes) === r.sha256, 'File changed after it was imported; select it again');
    return path;
  }
  read(asset: string, session: string) {
    const a = this.get(asset);
    assert(a.sessionId === session, 'This file is not available in the current conversation');
    return { asset: a, dataBase64: readFileSync(this.path(asset)).toString('base64') };
  }
}
