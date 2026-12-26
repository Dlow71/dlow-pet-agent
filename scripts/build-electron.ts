import { buildPaths } from './build-storage';
import { build } from 'esbuild';
import { mkdir, writeFile, cp, chmod, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
async function command(file: string, args: string[], cwd: string): Promise<string> {
  const { stdout } = await exec(file, args, { cwd, encoding: 'utf8' });
  return stdout.trim();
}

export interface ReleaseProvenance {
  sourceSha: string;
  lockfileSha256: string;
  nodeVersion: string;
  bunVersion: string;
  sourceClean: boolean;
}

export async function collectReleaseProvenance(
  root: string,
  isRelease: boolean,
  run = command,
): Promise<ReleaseProvenance | undefined> {
  if (!isRelease) return undefined;
  const sourceSha = await run('git', ['rev-parse', 'HEAD'], root);
  const sourceClean = !(await run('git', ['status', '--porcelain', '--untracked-files=normal'], root));
  if (!sourceClean) throw new Error('Formal Electron release requires a clean Git source tree.');
  // This identifies the root build input, not frozen staging dependencies:
  // desktop.ts installs the packaging staging tree separately without this lockfile.
  const lockfileSha256 = createHash('sha256').update(await readFile(resolve(root, 'bun.lock'))).digest('hex');
  const nodeVersion = await run('node', ['--version'], root);
  return { sourceSha, lockfileSha256, nodeVersion, bunVersion: Bun.version, sourceClean };
}

async function buildElectron() {
  const root = resolve(import.meta.dir, '..'),
    desktop = resolve(root, 'apps/desktop'),
    { app, resources } = buildPaths(root),
    out = resolve(app, 'electron-dist');
  const isPreview = process.env.DLOW_ELECTRON_RELEASE !== '1';
  const releaseProvenance = await collectReleaseProvenance(root, !isPreview);
  await mkdir(out, { recursive: true });
  await build({
    entryPoints: [resolve(desktop, 'electron/terminal-service.ts')],
    outfile: resolve(resources, 'terminal-service.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['node-pty', 'koffi'],
  });
  const ptySource = await realpath(resolve(desktop, 'node_modules/node-pty'));
  const ptyOutput = resolve(resources, 'node_modules/node-pty');
  await cp(ptySource, ptyOutput, {
    recursive: true,
    filter: (path) => {
      const parts = relative(ptySource, path).split(sep);
      return !/\.(pdb|map)$/i.test(path) && !parts.includes('src') &&
        !(parts[0] === 'prebuilds' && parts[1] && parts[1] !== `${process.platform}-${process.arch}`);
    },
  });
  // The npm prebuild archive can contain a non-executable macOS spawn helper.
  // Repair the bundled copy so both development and installed PTYs can launch.
  if (process.platform !== 'win32') {
    for (const directory of [
      'build/Release',
      'build/Debug',
      `prebuilds/${process.platform}-${process.arch}`,
    ]) {
      const helper = resolve(ptyOutput, directory, 'spawn-helper');
      if (existsSync(helper)) await chmod(helper, 0o755);
    }
  }
  await build({
    entryPoints: [resolve(desktop, 'electron/main.ts')],
    outfile: resolve(out, 'main.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['electron', 'node-pty', '@napi-rs/keyring', 'electron-updater', 'koffi'],
    banner: {
      js: "import { createRequire as __bundleCreateRequire } from 'node:module'; const require = __bundleCreateRequire(import.meta.url);",
    },
  });
  await build({
    entryPoints: [resolve(desktop, 'electron/preload.ts')],
    outfile: resolve(out, 'preload.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    external: ['electron'],
  });
  function resolveBuildFeedUrl(raw?: string): string | null {
    const trimmed = raw?.trim();
    if (!trimmed) return null;
    const parsed = new URL(trimmed);
    const allowLocal = process.env.DLOW_ALLOW_LOCAL_UPDATE_FEED === '1';
    const loopback =
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '::1' ||
      parsed.hostname === '[::1]';
    if (parsed.protocol !== 'https:' && !(allowLocal && parsed.protocol === 'http:' && loopback)) {
      throw new Error('DLOW_UPDATE_FEED_URL must use HTTPS');
    }
    if (!parsed.pathname.endsWith('/')) parsed.pathname += '/';
    parsed.search = '';
    parsed.hash = '';
    return parsed.href;
  }
  const updateFeedUrl = resolveBuildFeedUrl(process.env.DLOW_UPDATE_FEED_URL);
  const updateSigned = !isPreview && process.env.DLOW_ELECTRON_SIGNED === '1';
  await writeFile(
    resolve(out, 'build-info.json'),
    JSON.stringify({
      version: (await Bun.file(resolve(desktop, 'package.json')).json()).version,
      preview: isPreview,
      lite: isPreview && process.env.WAVEN_LITE === '1',
      updates: !isPreview && Boolean(updateFeedUrl),
      updateFeedUrl: !isPreview ? updateFeedUrl : null,
      updateSigned,
      ...(releaseProvenance ? { releaseProvenance } : {}),
    }),
  );
  await cp(resolve(root, 'assets/skills'), resolve(resources, 'skills'), { recursive: true });
  await cp(resolve(root, 'assets/branding/window-icon.png'), resolve(resources, 'icon.png'));
  await cp(resolve(root, 'assets/branding/app-icon.png'), resolve(resources, 'app-icon.png'));
  await cp(resolve(root, 'vendor/zcode-model-option-map/LICENSE'), resolve(resources, 'licenses/ZCode-LICENSE.txt'));
  await cp(resolve(root, 'vendor/zcode-model-option-map/UPSTREAM-NOTICE.md'), resolve(resources, 'licenses/ZCode-NOTICE.md'));
  console.log('Built Electron main process and sandboxed preload.');
}

if (import.meta.main) await buildElectron();
