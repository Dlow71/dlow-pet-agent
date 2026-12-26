import { execFile } from 'node:child_process';
import { lstatSync } from 'node:fs';

// lsof field output is grouped by process (p) and file descriptor (f). Never
// combine an inode with a device from a different descriptor or volume.
export function matchesOpenFile(fields: string, target: { dev: bigint; ino: bigint }) {
  if (!target.ino) return false;
  let device = false;
  let inode = false;
  for (const line of fields.split('\n')) {
    if (line.startsWith('f') || line.startsWith('p')) {
      device = inode = false;
    } else if (/^D0x[\da-f]+$/i.test(line)) {
      device = BigInt(line.slice(1)) === target.dev;
    } else if (line.startsWith('i')) {
      inode = line.slice(1) === target.ino.toString();
    }
    if (device && inode) return true;
  }
  return false;
}

// WPS for Mac can hold a writable descriptor with no sibling owner file.
// Probe only Office apps. Do not pass the document path or request filenames,
// user names or command lines. Ownership is a hint, separate from content checks.
export async function openInMacOffice(file: string) {
  if (process.platform !== 'darwin') return false;
  const target = lstatSync(file, { bigint: true });
  return new Promise<boolean>((resolve) => {
    execFile(
      '/usr/sbin/lsof',
      [
        '-nP',
        '-FpfDi',
        '-a',
        '-c',
        '/^(wps|wpp|et$|soffice|Microsoft|Pages|Keynote|Numbers)/i',
        '-d',
        '0-999999',
      ],
      { timeout: 1500, maxBuffer: 1024 * 1024, encoding: 'utf8' },
      (_error, fields) => resolve(matchesOpenFile(fields, target)),
    );
  });
}
