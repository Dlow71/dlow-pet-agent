import { imageSize } from 'image-size';
import {
  accessSync,
  constants,
  existsSync,
  openSync,
  closeSync,
  fsyncSync,
  fstatSync,
  unlinkSync,
  writeFileSync,
  lstatSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import {
  officeFormat,
  referenceFile,
  type OfficeSource,
  type DiskIssue,
  type OfficeVersion,
} from '../../../packages/contracts/src/office';
import { readOfficeArchive } from '../../../packages/capabilities/src/office-archive';
import { openInMacOffice } from './office-owner';
import type { Store } from './store';
import type { Vault } from './vault';
import { assert, atomicWrite, hash, id, inside, uuid } from './util';

const maximum = 24 * 1024 * 1024;
const mainPart = {
  docx: 'word/document.xml',
  xlsx: 'xl/workbook.xml',
  pptx: 'ppt/presentation.xml',
};

export async function validatePackage(name: string, bytes: Uint8Array) {
  const format = officeFormat(name);
  assert(format, 'Unsupported file type');
  const archive = await readOfficeArchive(bytes, true);
  assert(archive.has(mainPart[format]) && archive.has('_rels/.rels'), 'Invalid Office package');
  let embeddedSize = 0,
    pixels = 0;
  for (const [part, data] of archive) {
    if (/\/media\/.*\.(?:png|gif|jpe?g|bmp|webp)$/i.test(part)) {
      let dimension;
      try {
        dimension = imageSize(data);
      } catch {
        throw new Error('Unreadable image');
      }
      const { width, height } = dimension;
      assert(
        width && height && width * height <= 40000000 && (pixels += width * height) <= 120000000,
        'Image resolution too high',
      );
    }
    assert(
      !/^xl\/(?:connections\.xml|queryTables\/|macrosheets\/)/i.test(part),
      'Unsupported active content',
    );
    if (format === 'pptx' && /^ppt\/embeddings\/[^/]+\.xlsx$/i.test(part)) {
      embeddedSize += data.byteLength;
      assert(embeddedSize <= 8 * 1024 * 1024, 'Unsupported active content');
      await validatePackage(part, data);
      continue;
    }
    assert(
      !/(^|\/)(activeX|externalLinks|embeddings|_xmlsignatures)\//i.test(part),
      'Unsupported active content',
    );
    if (!/\.(xml|rels)$/i.test(part)) continue;
    const xml = Buffer.from(data.buffer, data.byteOffset, data.length).toString('utf8');
    assert(
      !/<!DOCTYPE|<!ENTITY|\x00|<(?:\w+:)?(?:documentProtection|writeProtection|sheetProtection|workbookProtection|altChunk)\b/i.test(
        xml,
      ),
      'Unsupported active content',
    );
    if (format === 'xlsx' && /^xl\//i.test(part))
      assert(
        !/<(?:\w+:)?(?:f|definedName)\b[^>]*>[^<]*(?:\b(?:WEBSERVICE|RTD|CALL|EXEC|REGISTER\.ID)\s*\(|\|[^<]*!)/i.test(
          xml,
        ),
        'Unsupported active content',
      );
    if (/\.rels$/i.test(part)) {
      for (const [rel] of xml.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/gi))
        assert(
          !/TargetMode\s*=\s*["']External/i.test(rel) || /\/hyperlink["']/i.test(rel),
          'Unsupported external resource',
        );
    }
  }
}

type Location = { owner: string; key: string; name: string; file: string };
// Office owner files are hints. Never open, remove, or override another editor's lock.
function diskIssue(location: Location): DiskIssue | undefined {
  const { file, name } = location;
  const directory = dirname(file);
  const markers = ['~$' + name, '.~lock.' + name + '#', '.~' + name];
  if (/\.docx$/i.test(name) && name.length > 7) markers.push('~$' + name.slice(2));
  if (markers.some((marker) => existsSync(join(directory, marker)))) return 'busy';
  try {
    accessSync(file, constants.W_OK);
    accessSync(directory, constants.W_OK);
  } catch {
    return 'readonly';
  }
}

function classifyFileError(error: unknown): DiskIssue | undefined {
  switch ((error as NodeJS.ErrnoException)?.code) {
    case 'EBUSY':
    case 'ETXTBSY':
    case 'EAGAIN':
      return 'busy';
    case 'EPERM':
    case 'EACCES':
    case 'EROFS':
      return 'readonly';
    case 'ENOENT':
    case 'ENOTDIR':
    case 'ENODEV':
      return 'missing';
  }
}

export const fileMessages: Record<DiskIssue, string> = {
  busy: 'This file may be open in Word, WPS or another app. Save and close it there, then retry.',
  readonly:
    'The file may be locked or read-only. Close the other editor or choose a writable location.',
  missing: 'The original file is unavailable. Check the folder or reconnect the drive.',
  changed: 'File changed on disk',
};
export class OfficeDesk {
  constructor(
    private store: Store,
    private vault: Vault,
    private savePath: (name: string) => Promise<string | null>,
  ) {}

  private locate(session: string, source: OfficeSource, requireFile = true): Location {
    if ('assetId' in source) {
      const asset = this.vault.get(id(source.assetId));
      assert(asset.sessionId === session && referenceFile.test(asset.name), 'File unavailable');
      return {
        owner: session,
        key: asset.id,
        name: asset.name,
        file: requireFile ? this.vault.path(asset.id) : '',
      };
    }
    const workspace = this.store.workspace(session);
    assert(workspace && workspace.id === id(source.workspaceId), 'Workspace changed');
    const path = source.path;
    assert(
      typeof path === 'string' &&
        path.length < 4096 &&
        referenceFile.test(path) &&
        path
          .split('/')
          .every(
            (p) => p && !p.startsWith('.') && !p.startsWith('~$') && !/[\\:\x00-\x1f]/.test(p),
          ),
      'Unsupported project file',
    );
    if (!requireFile) return { owner: workspace.id, key: path, name: basename(path), file: '' };
    const root = realpathSync.native(workspace.root);
    let file = root;
    for (const part of path.split('/')) {
      file = join(file, part);
      assert(!lstatSync(file).isSymbolicLink(), 'Symbolic links are not allowed');
    }
    const checked = inside(root, file);
    assert(lstatSync(checked).isFile(), 'File unavailable');
    return { owner: workspace.id, key: path, name: basename(path), file: checked };
  }

  private read({ file }: Location) {
    const stat = lstatSync(file);
    assert(stat.isFile() && stat.size > 0 && stat.size <= maximum, 'Select a file up to 24 MiB');
    const bytes = readFileSync(file);
    assert(bytes.length === stat.size, 'File changed on disk');
    return bytes;
  }
  private versions({ owner, key }: Location) {
    return this.store.all(
      'SELECT id,created,kind,base,length(data) AS size FROM office_versions WHERE owner=? AND source=? ORDER BY rowid DESC',
      owner,
      key,
    ) as OfficeVersion[];
  }
  private record(
    location: Location,
    bytes: Uint8Array,
    base: string,
    kind: OfficeVersion['kind'],
    preserveDraft = false,
  ) {
    const { owner, key } = location;
    // An unresumed draft belongs to a prior editing session. Do not rotate it away.
    if (preserveDraft || kind === 'original')
      this.store.run(
        "UPDATE office_versions SET kind='manual' WHERE owner=? AND source=? AND kind='draft'",
        owner,
        key,
      );
    this.store.run(
      'INSERT INTO office_versions VALUES(?,?,?,?,?,?,?,?)',
      uuid(),
      owner,
      key,
      Date.now(),
      kind,
      base,
      hash(bytes),
      bytes,
    );
    // A rotating draft plus explicit checkpoints. Keep the latest original separately.
    this.store.run(
      `DELETE FROM office_versions WHERE owner=? AND source=? AND id NOT IN
      (SELECT id FROM office_versions WHERE owner=? AND source=? AND kind NOT IN ('original','draft') ORDER BY rowid DESC LIMIT 10)
      AND id NOT IN (SELECT id FROM office_versions WHERE owner=? AND source=? AND kind='original' ORDER BY rowid DESC LIMIT 1)
      AND id NOT IN (SELECT id FROM office_versions WHERE owner=? AND source=? ORDER BY rowid DESC LIMIT 1)`,
      owner,
      key,
      owner,
      key,
      owner,
      key,
      owner,
      key,
    );
    assert(
      this.store.one('SELECT sum(length(data)) AS total FROM office_versions')!.total <=
        512 * 1024 * 1024,
      'Local version storage is full',
    );
  }

  async run(
    session: string,
    a: {
      action: string;
      source: OfficeSource;
      bytes?: Uint8Array;
      base?: string;
      head?: string | null;
      version?: string;
      kind?: string;
      note?: string;
      revision?: string;
      workspaceId?: string;
      preserveDraft?: boolean;
    },
  ) {
    const active = () => {
      assert(this.store.get('activeSessionId') === id(session), 'Conversation changed');
      return this.store.workspace(session);
    };
    const workspace = active();
    if (a.action === 'note' || a.action === 'save_note') {
      assert((workspace?.id ?? undefined) === a.workspaceId, 'Workspace changed');
      const key = 'office-note:' + (workspace?.id ?? session);
      const note = this.store.get(key) ?? '';
      if (a.action === 'note') return { note, revision: hash(note) };
      assert(
        typeof a.note === 'string' && a.note.length <= 24000 && a.revision === hash(note),
        'Note changed or too long',
      );
      this.store.set(key, a.note);
      return { note: a.note, revision: hash(a.note) };
    }
    assert(a.source && typeof a.source === 'object', 'File unavailable');
    const onDisk = ['open', 'reference', 'replace', 'status'].includes(a.action);
    const project = 'workspaceId' in a.source && !('assetId' in a.source);
    try {
      const location = this.locate(session, a.source, onDisk);
      const { owner, key, name } = location;
      const recheck = () => {
        active();
        assert(
          this.locate(session, a.source, onDisk).file === location.file,
          'File changed on disk',
        );
      };
      if (a.action === 'status') {
        assert(project && !!officeFormat(name), 'Unsupported project file');
        const issue = diskIssue(location);
        if (issue) return issue;
        const inUse = await openInMacOffice(location.file);
        recheck();
        if (inUse) return 'busy';
        return hash(this.read(location)) === a.base ? null : 'changed';
      }
      if (a.action === 'recover') {
        assert(project && !!officeFormat(name), 'Unsupported project file');
        const versions = this.versions(location);
        const last = versions[0];
        assert(last, 'Version unavailable');
        const stored = this.store.one(
          'SELECT data,checksum FROM office_versions WHERE id=? AND owner=? AND source=?',
          last.id,
          owner,
          key,
        );
        assert(stored && hash(stored.data) === stored.checksum, 'Version unavailable');
        return { name, bytes: stored.data, base: last.base, versions, issue: 'missing' };
      }
      if (a.action === 'open' || a.action === 'reference') {
        const bytes = this.read(location);
        const base = hash(bytes);
        if (a.action === 'reference' && a.base === base) return { base, unchanged: true };
        const checkOwner = project && a.action === 'open';
        const issue = checkOwner ? diskIssue(location) : undefined;
        const [inUse] = await Promise.all([
          checkOwner && !issue && openInMacOffice(location.file),
          (a.action === 'open' || officeFormat(name)) && validatePackage(name, bytes),
        ]);
        recheck();
        return {
          name,
          bytes,
          base,
          issue: inUse ? 'busy' : issue,
          versions: a.action === 'open' ? this.versions(location) : [],
        };
      }
      assert(officeFormat(name), 'Unsupported file type');
      if (a.action === 'history') {
        const item = this.store.one(
          'SELECT data,checksum FROM office_versions WHERE id=? AND owner=? AND source=?',
          id(a.version),
          owner,
          key,
        );
        assert(item && hash(item.data) === item.checksum, 'Version unavailable');
        return item.data;
      }
      if (a.action === 'clear') {
        assert((this.versions(location)[0]?.id ?? null) === a.head, 'Version changed');
        this.store.run('DELETE FROM office_versions WHERE owner=? AND source=?', owner, key);
        return [];
      }
      const { bytes, base } = a;
      assert(
        bytes instanceof Uint8Array &&
          bytes.length <= maximum &&
          typeof base === 'string' &&
          /^[0-9a-f]{64}$/.test(base),
        'Invalid Office package',
      );
      await validatePackage(name, bytes);
      recheck();
      if (a.action === 'export') {
        const ext = extname(name);
        const path = await this.savePath(
          basename(name, ext) + (a.kind === 'tracked' ? '-tracked' : '-edited') + ext,
        );
        if (!path) return false;
        active();
        assert(extname(path).toLowerCase() === ext.toLowerCase(), 'Choose a new file name');
        try {
          const fd = openSync(path, 'wx', 0o600);
          let complete = false;
          try {
            writeFileSync(fd, bytes);
            fsyncSync(fd);
            assert(hash(readFileSync(path)) === hash(bytes), 'File verification failed');
            complete = true;
          } finally {
            const created = complete ? undefined : fstatSync(fd, { bigint: true });
            closeSync(fd);
            if (created) {
              // Only remove this export's own incomplete output, never a replacement.
              const current = lstatSync(path, { bigint: true, throwIfNoEntry: false });
              if (current?.ino === created.ino && current.dev === created.dev) unlinkSync(path);
            }
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST')
            throw new Error('Choose a new file name');
          throw error;
        }
        return true;
      }
      if (project && a.action === 'replace') {
        const inUse = await openInMacOffice(location.file);
        recheck();
        assert(!inUse, fileMessages.busy);
      }
      const head = this.versions(location)[0];
      assert((head?.id ?? null) === a.head, 'Version changed');
      if (a.action === 'checkpoint') {
        const kind = a.kind;
        assert(
          kind === 'draft' || kind === 'revision' || kind === 'manual' || kind === 'restore',
          'Invalid version',
        );
        // Keep the original base even if another app has since changed the disk file.
        this.store.transaction(() =>
          this.record(location, bytes, base, kind, a.preserveDraft === true),
        );
        return this.versions(location);
      }
      if (a.action === 'replace') {
        assert(
          'workspaceId' in a.source && !('assetId' in a.source),
          'Original attachment is immutable',
        );
        const ensureWritable = () => {
          recheck();
          const issue = diskIssue(location);
          if (issue) throw new Error(fileMessages[issue]);
        };
        ensureWritable();
        const original = this.read(location);
        assert(hash(original) === base, 'File changed on disk');
        assert(
          head &&
            head.kind !== 'original' &&
            head.base === base &&
            this.store.one('SELECT checksum FROM office_versions WHERE id=?', head.id)?.checksum ===
              hash(bytes),
          'Save a checkpoint first',
        );
        // A failed rename must leave the working head intact, so retry works.
        this.store.transaction(() => {
          this.record(location, original, base, 'original');
          atomicWrite(location.file, bytes, () => {
            ensureWritable();
            assert(hash(this.read(location)) === base, 'File changed on disk');
          });
        });
        const saved = this.read(location);
        assert(hash(saved) === hash(bytes), 'File verification failed');
        return { base: hash(saved), versions: this.versions(location) };
      }
      throw new Error('Unknown Office action');
    } catch (error) {
      const issue = classifyFileError(error);
      if (issue && a.action === 'status') return issue;
      if ((error as NodeJS.ErrnoException)?.code === 'ENOSPC')
        throw new Error('Not enough disk space');
      if (issue && onDisk) throw new Error(fileMessages[issue]);
      throw error;
    }
  }
}
