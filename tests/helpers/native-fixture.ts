import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export async function nativeFixture(entry: string, args: string[] = [], nodeResources = resolve('apps/desktop/resources')) {
  const root = await mkdtemp(resolve('apps/desktop/electron-dist/dlow-native-fixture-'));
  try {
    const file = join(root, 'probe.mjs');
    await build({ entryPoints: [resolve(entry)], outfile: file, bundle: true, platform: 'node', format: 'esm', target: 'node22',
      external: ['electron', 'node-pty', '@napi-rs/keyring', 'electron-updater', 'koffi'],
      banner: { js: "import { createRequire as __fixtureRequire } from 'node:module'; const require = __fixtureRequire(import.meta.url);" },
    });
    return await promisify(execFile)(resolve(nodeResources, process.platform === 'win32' ? 'node.exe' : 'node'), [file, ...args], { timeout: 45000, windowsHide: true, maxBuffer: 1024 * 1024 });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
