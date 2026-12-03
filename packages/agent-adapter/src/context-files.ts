import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

const candidates = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD'];

/** Read only explicitly authorized directories; validate real paths before opening files. */
export function loadAllowedContextFiles(directories: string[]) {
  const files: { path: string; content: string }[] = [];
  const seen = new Set<string>();
  for (const directory of directories) {
    let root: string;
    try { root = realpathSync(directory); } catch { continue; }
    for (const name of candidates) {
      try {
        const path = realpathSync(join(root, name));
        const part = relative(root, path);
        if (isAbsolute(part) || part === '..' || part.startsWith(`..${sep}`)) continue;
        const info = statSync(path);
        if (!info.isFile() || info.size > 1024 * 1024) continue;
        if (!seen.has(path)) {
          const content = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
          files.push({ path, content });
          seen.add(path);
        }
        break;
      } catch { /* Missing, unreadable, or escaped context files are unavailable. */ }
    }
  }
  return files;
}
