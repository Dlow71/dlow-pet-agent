import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, realpathSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserCache, buildStorage, packageStorage, buildPaths } from '../scripts/build-storage';

test('package inputs, node_modules replacement and frontend stay in a single disposable job tree', () => {
  const disk = mkdtempSync(join(tmpdir(), 'waven-package-inputs-'));
  try {
    const checkout = join(disk, 'checkout');
    const job = join(disk, 'package staging with spaces');
    const args = ['--package-stage', job];
    expect(() => buildPaths(checkout, args)).toThrow('staging directory');
    expect(existsSync(job)).toBe(false);
    mkdirSync(job);
    expect(buildPaths(checkout, args)).toEqual({
      app: join(job, 'app'),
      resources: join(job, 'resources'),
      dependencies: join(job, 'runtime-staging'),
    });
    expect(buildPaths(checkout, [])).toEqual({
      app: join(checkout, 'apps', 'desktop'),
      resources: join(checkout, 'apps', 'desktop', 'resources'),
      dependencies: join(checkout, '.local', 'runtime-staging'),
    });
  } finally {
    rmSync(disk, { recursive: true, force: true });
  }
});

test('a build disk isolates platform caches, preview builds and releases without recreating a missing mount', () => {
  const temp = mkdtempSync(join(tmpdir(), 'waven-build-storage-'));
  try {
    const disk = realpathSync(temp);
    expect(buildStorage('')).toBeUndefined();
    expect(() => buildStorage('./missing')).toThrow('absolute');
    expect(() => buildStorage(join(disk, 'missing'))).toThrow('mounted');
    expect(existsSync(join(disk, 'missing'))).toBe(false);
    const file = join(disk, 'test');
    writeFileSync(file, '');
    expect(() => buildStorage(file)).toThrow('directory');
    const mac = buildStorage(disk, 'darwin', 'arm64')!;
    const win = buildStorage(disk, 'win32', 'x64')!;
    expect(mac.staging).toBe(join(disk, 'darwin-arm64', 'staging'));
    expect(mac.browser).not.toBe(win.browser);
    expect(mac.setup).toBe(join(disk, 'darwin-arm64', 'setup'));
    expect(win.feed).toBe(join(disk, 'win32-x64', 'update-feed'));
    expect(
      new Set([mac.output(true, false), mac.output(false, false), mac.output(false, true)]).size,
    ).toBe(3);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('a checkout remembers its package disk without silently falling back when it is unplugged', () => {
  const checkout = mkdtempSync(join(tmpdir(), 'waven-checkout-'));
  const disk = realpathSync(mkdtempSync(join(tmpdir(), 'waven packages-')));
  try {
    const env: NodeJS.ProcessEnv = {};
    expect(packageStorage(checkout, env)).toBeUndefined();
    expect(env).toEqual({});
    mkdirSync(join(checkout, '.local'));
    const setting = join(checkout, '.local', 'waven-package-root');
    writeFileSync(setting, '\n');
    expect(() => packageStorage(checkout, env)).toThrow('empty');
    writeFileSync(setting, disk + '\n');
    expect(browserCache(checkout, env)).toBe(buildStorage(disk)!.browser);
    expect(browserCache(checkout, { WAVEN_BUILD_ROOT: '' })).toBe(
      join(checkout, '.local', 'browser-cache'),
    );
    expect(env).toEqual({});
    expect(existsSync(buildStorage(disk)!.browser)).toBe(false);
    const storage = packageStorage(checkout, env)!;
    expect(env.WAVEN_BUILD_ROOT).toBe(disk);
    expect(storage.browser).toBe(buildStorage(env.WAVEN_BUILD_ROOT)!.browser);
    expect(env.TMP).toBe(storage.temp);
    expect(env.TEMP).toBe(storage.temp);
    expect(env.TMPDIR).toBe(storage.temp);
    expect(existsSync(storage.temp)).toBe(true);
    rmSync(disk, { recursive: true });
    expect(() => packageStorage(checkout, {})).toThrow('mounted');
    expect(browserCache(checkout, {})).toBe(join(checkout, '.local', 'browser-cache'));
    expect(() => browserCache(checkout, { WAVEN_BUILD_ROOT: disk })).toThrow('mounted');
    expect(existsSync(disk)).toBe(false);
    expect(packageStorage(checkout, { WAVEN_BUILD_ROOT: '' })).toBeUndefined();
    expect(packageStorage(checkout, { WAVEN_BUILD_ROOT: checkout })!.root).toBe(
      realpathSync(checkout),
    );
  } finally {
    rmSync(checkout, { recursive: true, force: true });
    rmSync(disk, { recursive: true, force: true });
  }
});
