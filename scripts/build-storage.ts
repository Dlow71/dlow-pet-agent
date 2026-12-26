import { isAbsolute, join } from 'node:path';
import { mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';

// Only the packager passes this private argument, pointing to its own fresh
// directory. Ordinary development and tests keep the checkout's build paths.
export function buildPaths(checkout: string, args = process.argv.slice(2)) {
  const index = args.indexOf('--package-stage');
  if (index === -1) {
    const app = join(checkout, 'apps', 'desktop');
    return {
      app,
      resources: join(app, 'resources'),
      dependencies: join(checkout, '.local', 'runtime-staging'),
    };
  }
  const stage = args[index + 1];
  if (!stage || !isAbsolute(stage) || !statSync(stage, { throwIfNoEntry: false })?.isDirectory())
    throw new Error('Missing package staging directory');
  return {
    app: join(stage, 'app'),
    resources: join(stage, 'resources'),
    dependencies: join(stage, 'runtime-staging'),
  };
}

/** An explicitly configured disk must be mounted. Never recreate a missing
 * volume directory on the startup disk, or change ordinary checkout builds. */
export function buildStorage(
  path = process.env.WAVEN_BUILD_ROOT,
  platform = process.platform,
  arch = process.arch,
) {
  if (!path) return undefined;
  if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory())
    throw new Error(
      'WAVEN_BUILD_ROOT must be an existing absolute directory. Check that the build disk is mounted.',
    );
  const root = realpathSync(path);
  const base = join(root, platform + '-' + arch);
  return {
    root,
    temp: join(base, 'tmp'),
    browser: join(base, 'browser-cache'),
    staging: join(base, 'staging'),
    setup: join(base, 'setup'),
    feed: join(base, 'update-feed'),
    output: (release: boolean, lite: boolean) =>
      join(base, release ? 'release' : lite ? 'preview-lite' : 'preview'),
  };
}

function preferredRoot(checkout: string, env: NodeJS.ProcessEnv) {
  if (env.WAVEN_BUILD_ROOT !== undefined) return env.WAVEN_BUILD_ROOT;
  try {
    const path = readFileSync(join(checkout, '.local', 'waven-package-root'), 'utf8').trim();
    if (!path)
      throw new Error('.local/waven-package-root is empty. Specify the mounted build directory.');
    return path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

// A normal build can reuse the pinned Chromium on a mounted build disk. A
// disconnected preference must not stop an otherwise self-contained checkout.
export function browserCache(checkout: string, env: NodeJS.ProcessEnv = process.env) {
  const local = join(checkout, '.local', 'browser-cache');
  if (env.WAVEN_BUILD_ROOT !== undefined)
    return buildStorage(env.WAVEN_BUILD_ROOT)?.browser ?? local;
  try {
    const path = preferredRoot(checkout, env);
    return path ? buildStorage(path)!.browser : local;
  } catch {
    return local;
  }
}

// Packaging is stricter. Never let a missing disk redirect a native release
// to the startup volume.
export function packageStorage(checkout: string, env: NodeJS.ProcessEnv = process.env) {
  const path = preferredRoot(checkout, env);
  if (path === undefined) return undefined;
  const storage = buildStorage(path);
  if (!storage) return;
  mkdirSync(storage.temp, { recursive: true });
  env.WAVEN_BUILD_ROOT = storage.root;
  // Electron builder, Bun and their native children consult different names.
  env.TMPDIR = env.TMP = env.TEMP = storage.temp;
  return storage;
}
