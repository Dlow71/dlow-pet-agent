import { lstat, open, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ensureTool } from './bundled-code-tools';

export interface Workspace {
  id?: string;
  root: string;
  name: string;
  commands: boolean;
}

const exec = promisify(execFile);
const skipped = new Set([
  '.git',
  'node_modules',
  'target',
  'dist',
  '.next',
  '.venv',
  '__pycache__',
]);

/** Compare filesystem identities; access still requires workspacePath validation. */
export function canonicalPath(path: string): string {
  try {
    // Match fs.promises.realpath used by skill discovery. On Windows the
    // JS implementation can retain 8.3 aliases such as RUNNER~1.
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/** Canonicalize every ancestor, including ancestors of a not-yet-created file. */
export async function workspacePath(root: string, path = '.'): Promise<string> {
  const canonicalRoot = await realpath(root);
  const target = resolve(root, path);
  const inside = (candidate: string) => {
    const part = relative(canonicalRoot, candidate);
    return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`);
  };
  // macOS exposes the same temporary directory through /var and /private/var.
  // Check containment after resolving ancestors so either spelling is accepted.
  if (relative(resolve(root), target).split(sep).includes('.git'))
    throw new Error('Path is outside this workspace or belongs to Git metadata');
  let ancestor = target;
  for (;;) {
    try {
      const canonical = await realpath(ancestor);
      if (!inside(canonical)) throw new Error('Path resolves outside this workspace');
      if (relative(canonicalRoot, canonical).split(sep).includes('.git'))
        throw new Error('Git metadata is not editable through file tools');
      return resolve(canonical, relative(ancestor, target));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // A dangling link must not be mistaken for a new regular file.
      try {
        if ((await lstat(ancestor)).isSymbolicLink()) throw new Error('Dangling symbolic link');
      } catch (linkError) {
        if ((linkError as NodeJS.ErrnoException).code !== 'ENOENT') throw linkError;
      }
      if (ancestor === canonicalRoot) throw error;
      ancestor = dirname(ancestor);
    }
  }
}

export async function workspaceIndex(root: string, query = '') {
  const binary = await ensureTool('fd');
  const args = [
    '--type',
    'f',
    '--hidden',
    '--exclude',
    '.git',
    '--exclude',
    'node_modules',
    '--exclude',
    'target',
    '--exclude',
    'dist',
    '--max-results',
    '20001',
    '--fixed-strings',
    '--ignore-case',
    '--full-path',
    '--',
    query,
    '.',
  ];
  const { stdout } = await exec(binary, args, {
    cwd: root,
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  const files = stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((file) => file.replace(/^\.\//, '').split(sep).join('/'));
  return { files: files.slice(0, 20000), truncated: files.length > 20000 };
}

export async function inspectWorkspace(root: string): Promise<Workspace> {
  const canonical = await realpath(root);
  if (!(await stat(canonical)).isDirectory()) throw new Error('Choose a project folder');
  return { root: canonical, name: basename(canonical), commands: false };
}

export async function workspaceFiles(root: string, path = '.') {
  root = await realpath(root);
  const absolute = await workspacePath(root, path);
  const entries = await readdir(absolute, { withFileTypes: true });
  return entries
    .filter((entry) => !skipped.has(entry.name))
    .sort(
      (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
    )
    .slice(0, 500)
    .map((entry) => ({
      name: entry.name,
      path: relative(root, resolve(absolute, entry.name)).split(sep).join('/'),
      directory: entry.isDirectory(),
      symlink: entry.isSymbolicLink(),
    }));
}

export async function readProjectDocument(root: string, path: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (
    typeof path !== 'string' ||
    path.length > 4096 ||
    !/\.(docx|xlsx|pptx|pdf|txt|md|csv|json)$/i.test(path) ||
    path
      .split('/')
      .some((p) => !p || p.startsWith('.') || p.startsWith('~$') || /[\\:\x00-\x1f]/.test(p))
  ) {
    throw new Error('Choose an Office, PDF or text file within the selected project');
  }
  const absolute = await workspacePath(root, path);
  if (absolute !== resolve(await realpath(root), path) || !(await lstat(absolute)).isFile())
    throw new Error('Choose a regular project document');
  const file = await open(absolute, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < 1 || info.size > 24 * 1024 * 1024)
      throw new Error('Select a file up to 24 MiB');
    const bytes = await file.readFile({ signal });
    const end = await file.stat();
    const current = await lstat(absolute);
    if (
      bytes.length !== info.size ||
      end.size !== info.size ||
      end.mtimeMs !== info.mtimeMs ||
      !current.isFile() ||
      current.ino !== info.ino ||
      current.dev !== info.dev ||
      (await workspacePath(root, path)) !== absolute
    )
      throw new Error('File changed on disk');
    return bytes;
  } finally {
    await file.close();
  }
}

export async function readWorkspaceFile(root: string, path: string) {
  const absolute = await workspacePath(root, path);
  const info = await stat(absolute);
  if (!info.isFile() || info.size > 1024 * 1024)
    throw new Error('Preview supports text files up to 1 MiB');
  const bytes = await readFile(absolute);
  if (bytes.includes(0)) throw new Error('This file is binary');
  return {
    path,
    text: bytes.toString('utf8'),
    revision: createHash('sha256').update(bytes).digest('hex'),
  };
}

export async function saveWorkspaceFile(
  root: string,
  path: string,
  text: string,
  revision: string,
) {
  if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('File exceeds 1 MiB');
  const absolute = await workspacePath(root, path);
  const current = await readWorkspaceFile(root, path);
  if (current.revision !== revision) throw new Error('File changed on disk. Reload before saving.');
  await writeFile(absolute, text, 'utf8');
  return readWorkspaceFile(root, path);
}

/** Fixed read-only Git commands. No hooks, external diff drivers, or textconv. */
export async function workspaceGit(root: string, path?: string) {
  const run = async (args: string[]) => {
    const { stdout } = await exec(
      'git',
      ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args],
      {
        cwd: root,
        timeout: 10_000,
        maxBuffer: 2 * 1024 * 1024,
        env: process.env,
        windowsHide: true,
      },
    );
    return stdout;
  };
  try {
    const top = await run(['rev-parse', '--show-toplevel']);
    if ((await realpath(top.trim())) !== (await realpath(root)))
      return {
        available: false,
        reason: 'Open the Git repository root to review changes.',
        files: [],
      };
    if (path !== undefined) {
      await workspacePath(root, path);
      const args = ['--no-ext-diff', '--no-textconv', '--', path];
      const [working, staged] = await Promise.all([
        run(['diff', ...args]),
        run(['diff', '--cached', ...args]),
      ]);
      return { available: true, working, staged };
    }
    const raw = await run(['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
    const chunks = raw.split('\0');
    const files: { path: string; status: string; originalPath?: string }[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const entry = chunks[i];
      if (!entry) continue;
      const code = entry.slice(0, 2);
      files.push({
        path: entry.slice(3),
        status: code,
        originalPath: /[RC]/.test(code) ? chunks[++i] : undefined,
      });
    }
    const branch = (await run(['branch', '--show-current'])).trim();
    return { available: true, branch, files };
  } catch {
    return {
      available: false,
      reason: 'Git is unavailable or this folder is not a repository.',
      files: [],
    };
  }
}

export async function workspaceInstructions(root: string): Promise<string> {
  try {
    const document = await readWorkspaceFile(root, 'AGENTS.md');
    return document.text.slice(0, 24000);
  } catch {
    return '';
  }
}
