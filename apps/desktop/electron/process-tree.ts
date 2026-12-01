import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { assert } from './util';
// A job handle belongs to the host. Windows closes it even after a host crash,
// terminating only this application's private worker and its descendants.
export function ownProcessTree(pid: number): { close(): void } {
  if (process.platform !== 'win32')
    return {
      close() {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {}
      },
    };
  const require = createRequire(import.meta.url);
  const koffi = require('koffi');
  const kernel = koffi.load('kernel32.dll');
  const create = kernel.func(
    'void * __stdcall CreateJobObjectW(void *attributes, const char16_t *name)',
  );
  const set = kernel.func(
    'bool __stdcall SetInformationJobObject(void *job, int informationClass, const void *information, uint32_t length)',
  );
  const open = kernel.func(
    'void * __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t processId)',
  );
  const assign = kernel.func('bool __stdcall AssignProcessToJobObject(void *job, void *process)');
  const close = kernel.func('bool __stdcall CloseHandle(void *handle)');
  const job = create(null, null);
  assert(job, 'Cannot create private worker job');
  // Windows x64/ARM64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION.
  const limits = Buffer.alloc(144);
  limits.writeUInt32LE(0x2000, 16);
  if (!set(job, 9, limits, limits.length)) {
    close(job);
    throw new Error('Cannot configure private worker job');
  }
  const processHandle = open(0x1101, false, pid);
  if (!processHandle) {
    close(job);
    throw new Error('Cannot own worker process');
  }
  const assigned = assign(job, processHandle);
  close(processHandle);
  if (!assigned) {
    close(job);
    throw new Error('Cannot attach private worker process tree');
  }
  let closed = false;
  return {
    close() {
      if (!closed) {
        closed = true;
        close(job);
      }
    },
  };
}
export function unixProcessIdentity(pid: number): string | null {
  try {
    return (
      execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
        encoding: 'utf8',
        timeout: 2000,
      }).trim() || null
    );
  } catch {
    return null;
  }
}
export function unixOwnedGroup(pid: number, parent: number): string | null {
  if (process.platform === 'win32') return null;
  try {
    const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,pgid='], {
      encoding: 'utf8',
      timeout: 2000,
    })
      .trim()
      .split('\n')
      .map((line) => line.trim().split(/\s+/).map(Number));
    const entry = rows.find((r) => r[0] === pid);
    if (!entry || entry[2] !== pid) return null;
    let current = entry[1];
    const seen = new Set<number>();
    while (current > 1 && !seen.has(current)) {
      if (current === parent) return unixProcessIdentity(pid);
      seen.add(current);
      current = rows.find((r) => r[0] === current)?.[1] ?? 0;
    }
  } catch {}
  return null;
}
