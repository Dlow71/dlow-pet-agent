import { lstat, readFile, statfs, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Must match the staging package name in scripts/desktop.ts and electron-updater's
// Windows cache base. This directory is independent of the Electron profile.
export function windowsUpdateCacheDir() {
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  return join(local, 'dlowapi-desktop-updater');
}

function installerName(version: string) {
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?$/.test(version)) return null;
  return `Waven-${version}-win-x64.exe`;
}

async function pendingInfo(pending: string) {
  const path = join(pending, 'update-info.json');
  const entry = await lstat(path);
  if (!entry.isFile() || entry.size > 16 * 1024) return null;
  const info = JSON.parse(await readFile(path, 'utf8'));
  return typeof info?.fileName === 'string' ? info : null;
}

// NSIS copies the installed package to installer.exe for the next differential
// update. Only remove the redundant, version-specific copy in pending. Never
// clear the whole directory, which may contain an unapplied newer release.
export async function cleanupInstalledUpdate(cache: string, installedVersion: string) {
  const name = installerName(installedVersion);
  if (!name) return;
  const pending = join(cache, 'pending');
  const file = join(pending, name);
  // A relaunch may precede the NSIS process releasing its executable.
  for (const wait of [0, 2500, 10000]) {
    if (wait) await delay(wait, undefined, { ref: false });
    try {
      if (!(await lstat(cache)).isDirectory() || !(await lstat(pending)).isDirectory()) return;
      if (!(await lstat(file)).isFile()) return;
      await unlink(file);
      if ((await pendingInfo(pending))?.fileName === name) {
        // A later full download without a blockmap must not promote this
        // old pending map to the new baseline. The installed map lives above.
        const blockmap = join(pending, 'current.blockmap');
        if ((await lstat(blockmap).catch(() => null))?.isFile()) await unlink(blockmap);
        await unlink(join(pending, 'update-info.json'));
      }
      return;
    } catch (error) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return;
    }
  }
}

export interface InstallerDownload {
  size: number;
  sha512: string;
}

// Even when only a few ranges are transferred, the downloader reconstructs
// the entire new EXE on disk before checking its SHA-512.
export async function hasDownloadSpace(cache: string, version: string, file: InstallerDownload) {
  const name = installerName(version);
  if (!name || !Number.isSafeInteger(file.size) || file.size <= 0) return true;
  const pending = join(cache, 'pending');
  const disk = await statfs(pending)
    .catch(() => statfs(cache))
    .catch(() => statfs(dirname(cache)))
    .catch(() => null);
  if (!disk || disk.bavail * disk.bsize >= file.size) return true;
  // A previous launch may already have completed the download. Let the updater
  // verify that cached package instead of requiring space for another copy.
  const info = await pendingInfo(pending).catch(() => null);
  if (info?.fileName !== name || !file.sha512 || info.sha512 !== file.sha512) return false;
  const entry = await lstat(join(pending, name)).catch(() => null);
  return entry?.isFile() === true && entry.size === file.size;
}
