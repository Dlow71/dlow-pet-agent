import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, rmdir, readdir, readFile, readlink, realpath, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { buildCnbDownloadBaseUrl, prepareUpdateFeed } from './prepare-update-feed';
import { compareSemver, parseUpdateManifestYaml } from '../apps/desktop/electron/updates';

export const FEED_URL = 'https://updates.dlowapi.me/dlowapi/';
export const RELEASE_NOTES = 'Mac（Apple Silicon）手动更新。请先保存工作并完全退出 Waven，再打开 DMG，将 Waven 拖入「应用程序」并选择替换。本版未经 Apple 公证。\n\nMac (Apple silicon) manual update. Save your work and quit Waven. Open the DMG, drag Waven to Applications and choose Replace. This build is not notarized by Apple.';
const exec = promisify(execFile);
const projectRoot = resolve(import.meta.dir, '..');
// Rechecked against both the public Mac feed and the origin before 0.7.0.
const baselineHash = '0d2f640965e36a1c365883d83830117421a9b5bb361a87c17162f6f69b8717e6';

export interface FileDigest {
  name: string;
  size: number;
  sha256: string;
  sha512: string;
}

function requireCondition(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

async function command(file: string, args: string[], cwd = projectRoot) {
  const { stdout } = await exec(file, args, { cwd, timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

export function assertContained(root: string, target: string) {
  const rel = relative(resolve(root), resolve(target));
  requireCondition(rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel), `Path escapes candidate: ${target}`);
}

export async function digestFile(path: string): Promise<FileDigest> {
  const hashes = [createHash('sha256'), createHash('sha512')];
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += chunk.length;
    for (const hash of hashes) hash.update(chunk);
  }
  return { name: basename(path), size, sha256: hashes[0].digest('hex'), sha512: hashes[1].digest('base64') };
}

// Framework links are legitimate only when their resolved target stays in the bundle.
export async function assertSafeTree(path: string, boundary = path): Promise<void> {
  const info = await lstat(path);
  boundary = await realpath(boundary);
  if (info.isSymbolicLink()) {
    assertContained(boundary, await realpath(path));
    return;
  }
  requireCondition(info.isFile() || info.isDirectory(), `Unsupported candidate entry: ${path}`);
  if (info.isDirectory()) {
    for (const entry of await readdir(path)) await assertSafeTree(join(path, entry), boundary);
  }
}

export function validateZipEntries(entries: Array<{ name: string; link?: string }>) {
  // ZIP paths always use slash separators. On Windows the native dirname()
  // of a drive root is the drive root itself and can never reach '/'.
  const names = new Set<string>();
  for (const entry of entries) {
    requireCondition(!posix.isAbsolute(entry.name) && !entry.name.includes('\\') && !entry.name.includes('\0') && !entry.name.split('/').includes('..'), `Unsafe ZIP entry: ${entry.name}`);
    requireCondition(entry.name.startsWith('Waven.app/') || entry.name.startsWith('__MACOSX/'), `Unexpected ZIP entry: ${entry.name}`);
    const normalizedName = posix.resolve('/', entry.name);
    requireCondition(!names.has(normalizedName), `Duplicate ZIP entry: ${entry.name}`);
    names.add(normalizedName);
    if (entry.link !== undefined) {
      requireCondition(!posix.isAbsolute(entry.link) && !/^[a-z]:/i.test(entry.link) && !entry.link.includes('\\') && !entry.link.includes('\0'), `Unsafe ZIP link: ${entry.name}`);
      const destination = posix.resolve('/', posix.dirname(entry.name), entry.link);
      requireCondition(destination === '/Waven.app' || destination.startsWith('/Waven.app/'), `ZIP link escapes candidate: ${entry.name}`);
    }
  }
  // Check normalized names in a second pass: archive ordering and ./ aliases
  // must not allow extraction to traverse an earlier (or later) symlink.
  const links = new Set(entries.filter(entry => entry.link !== undefined).map(entry => posix.resolve('/', entry.name)));
  for (const entry of entries) {
    const path = posix.resolve('/', entry.name);
    let parent = posix.dirname(path);
    while (parent !== '/') {
      requireCondition(!links.has(parent), `ZIP entry has symlink parent: ${entry.name}`);
      parent = posix.dirname(parent);
    }
    requireCondition(entry.link !== undefined || !links.has(path), `ZIP entry aliases symlink: ${entry.name}`);
  }
}

async function preflightZip(path: string, root: string) {
  const req = createRequire(join(root, 'packages/capabilities/package.json'));
  const yauzl = req('yauzl');
  return new Promise<void>((resolveZip, reject) => {
    yauzl.open(path, { lazyEntries: true }, (error: Error | null, zip: any) => {
      if (error) return reject(error);
      const entries: Array<{ name: string; link?: string }> = [];
      const fail = (error: Error) => { zip.close(); reject(error); };
      zip.on('error', fail);
      zip.on('entry', (entry: any) => {
        const row: { name: string; link?: string } = { name: entry.fileName };
        entries.push(row);
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (mode !== 0o120000) { zip.readEntry(); return; }
        if (entry.uncompressedSize > 4096) return fail(new Error('ZIP symlink target too large'));
        zip.openReadStream(entry, (error: Error | null, stream: any) => {
          if (error) return fail(error);
          const chunks: Buffer[] = [];
          stream.on('error', fail);
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => {
            row.link = Buffer.concat(chunks).toString('utf8');
            zip.readEntry();
          });
        });
      });
      zip.on('end', () => {
        try { validateZipEntries(entries); resolveZip(); } catch (error) { reject(error); }
      });
      zip.readEntry();
    });
  });
}

export async function inspectArtifacts(releaseDir: string, version: string) {
  requireCondition(/^\d+\.\d+\.\d+$/.test(version), 'Stable version must be X.Y.Z');
  requireCondition(!(await lstat(releaseDir)).isSymbolicLink(), 'Candidate directory cannot be a symlink');
  const prefix = `Waven-${version}-mac-arm64`;
  const required = [`${prefix}.dmg`, `${prefix}.zip`, `${prefix}.zip.blockmap`];
  const canonicalReleaseDir = await realpath(releaseDir);
  const entries = await readdir(releaseDir);
  const allowed = new Set([...required, `${prefix}.dmg.blockmap`, 'mac-arm64', 'builder-debug.yml', 'builder-effective-config.yaml', 'electron-mac.yml', 'latest-mac.yml']);
  for (const entry of entries) requireCondition(allowed.has(entry), `Unexpected candidate entry (Preview/version/architecture/debug mixture): ${entry}`);
  for (const entry of required) requireCondition(entries.includes(entry), `Missing required artifact: ${entry}`);
  const appDirectory = join(releaseDir, 'mac-arm64');
  requireCondition(!(await lstat(appDirectory)).isSymbolicLink(), 'Unpacked app directory cannot be linked');
  const unpacked = await readdir(appDirectory);
  requireCondition(unpacked.length === 1 && unpacked[0] === 'Waven.app', 'Unpacked output must contain only Waven.app');
  const files: FileDigest[] = [];
  for (const name of [...required, `${prefix}.dmg.blockmap`].filter(name => entries.includes(name))) {
    const path = join(releaseDir, name);
    const info = await lstat(path);
    requireCondition(info.isFile() && !info.isSymbolicLink() && info.size > 0, `Empty or linked artifact: ${name}`);
    assertContained(canonicalReleaseDir, await realpath(path));
    files.push(await digestFile(path));
  }
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

export function assertUnchanged(before: FileDigest[], after: FileDigest[]) {
  requireCondition(JSON.stringify(before) === JSON.stringify(after), 'Candidate changed: same-name bytes, size, or artifact set was replaced');
}

export function validateBundleFacts(version: string, rootVersion: string, desktopVersion: string, plist: any, info: any, packaged: any, architecture: string) {
  for (const [name, actual] of Object.entries({ rootVersion, desktopVersion, plistVersion: plist.CFBundleShortVersionString, plistBuild: plist.CFBundleVersion, buildInfoVersion: info.version, packagedVersion: packaged.version })) {
    requireCondition(actual === version, `${name}: expected ${version}, received ${String(actual)}`);
  }
  requireCondition(plist.CFBundleIdentifier === 'com.dlow.pet-agent', 'Wrong Bundle ID');
  requireCondition(plist.CFBundleName === 'Waven' && plist.CFBundleExecutable === 'Waven', 'Wrong Waven bundle name/executable');
  requireCondition(architecture.trim() === 'arm64', `Wrong executable architecture: ${architecture}`);
  for (const [key, value] of Object.entries({ preview: false, lite: false, updates: true, updateSigned: false, updateFeedUrl: FEED_URL })) {
    requireCondition(info[key] === value, `build-info.${key}: expected ${JSON.stringify(value)}, received ${JSON.stringify(info[key])}`);
  }
}

export function validateProvenance(provenance: any, sourceSha: string, lockSha256: string) {
  requireCondition(provenance?.sourceClean === true, 'Missing clean build-time provenance');
  requireCondition(provenance.sourceSha === sourceSha, 'Candidate was built from another source commit');
  requireCondition(provenance.lockfileSha256 === lockSha256, 'Candidate was built with another lockfile');
  requireCondition(provenance.nodeVersion === 'v22.22.0' && provenance.bunVersion === '1.3.14', 'Candidate build toolchain provenance mismatch');
}

function tools(root: string) {
  const desktopRequire = createRequire(join(root, 'apps/desktop/package.json'));
  const builderRequire = createRequire(desktopRequire.resolve('electron-builder/package.json'));
  const libRequire = createRequire(builderRequire.resolve('app-builder-lib/package.json'));
  const updaterRequire = createRequire(desktopRequire.resolve('electron-updater/package.json'));
  return { asar: libRequire('@electron/asar'), yaml: updaterRequire('js-yaml') };
}

async function treeDigests(root: string): Promise<Array<{ path: string; sha256?: string; link?: string }>> {
  const rows: Array<{ path: string; sha256?: string; link?: string }> = [];
  async function visit(path: string) {
    const info = await lstat(path);
    if (info.isSymbolicLink()) rows.push({ path: relative(root, path), link: await readlink(path) });
    else if (info.isDirectory()) for (const entry of (await readdir(path)).sort()) await visit(join(path, entry));
    else rows.push({ path: relative(root, path), sha256: (await digestFile(path)).sha256 });
  }
  await visit(root);
  return rows;
}

export async function assertNodeMatchesToolchain(bundledNode: string, trustedNode: string): Promise<void> {
  const originals = await Promise.all([bundledNode, trustedNode].map(digestFile));
  const scratch = await mkdtemp(join(tmpdir(), 'waven-node-verify-'));
  try {
    const normalized: FileDigest[] = [];
    for (const [index, executable] of [bundledNode, trustedNode].entries()) {
      requireCondition(await command('/usr/bin/lipo', ['-archs', executable]) === 'arm64', 'Bundled and trusted Node must be arm64');
      await command('/usr/bin/codesign', ['--verify', '--strict', executable]);
      const directory = join(scratch, String(index));
      await mkdir(directory);
      const copy = join(directory, 'node');
      await cp(executable, copy);
      // Re-sign only scratch copies: removing signatures alone leaves different LINKEDIT sizes.
      await command('/usr/bin/codesign', ['--remove-signature', copy]);
      await command('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', 'waven-node-validation', '--timestamp=none', copy]);
      normalized.push(await digestFile(copy));
    }
    requireCondition(normalized[0].sha256 === normalized[1].sha256, 'Bundled Node differs from trusted pinned toolchain bytes after signature normalization');
    assertUnchanged(originals, await Promise.all([bundledNode, trustedNode].map(digestFile)));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function inspectBundle(app: string, root: string, version: string) {
  requireCondition((await lstat(app)).isDirectory(), `Missing app directory: ${app}`);
  await assertSafeTree(app);
  const plist = JSON.parse(await command('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')]));
  const archive = join(app, 'Contents/Resources/app.asar');
  const { asar } = tools(root);
  asar.uncache(archive);
  const info = JSON.parse(asar.extractFile(archive, 'electron-dist/build-info.json').toString());
  const packaged = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  const rootPkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const desktopPkg = JSON.parse(await readFile(join(root, 'apps/desktop/package.json'), 'utf8'));
  const architecture = await command('/usr/bin/lipo', ['-archs', join(app, 'Contents/MacOS/Waven')]);
  validateBundleFacts(version, rootPkg.version, desktopPkg.version, plist, info, packaged, architecture);
  const runtime = join(app, 'Contents/Resources/runtime');
  const runtimeInfo = JSON.parse(await readFile(join(runtime, 'runtime-info.json'), 'utf8'));
  requireCondition(runtimeInfo.platform === 'darwin' && runtimeInfo.arch === 'arm64', 'Runtime platform/architecture mismatch');
  const bundledNode = join(runtime, 'node');
  const trustedNode = await command('node', ['-p', 'process.execPath']);
  requireCondition(await command('node', ['--version']) === 'v22.22.0', 'Trusted Node must be 22.22.0');
  await assertNodeMatchesToolchain(bundledNode, trustedNode);
  for (const file of ['runtime.mjs', 'pi-host-sdk.mjs', 'node_modules/@earendil-works/pi-coding-agent/package.json', 'node_modules/@earendil-works/pi-agent-core/package.json', 'node_modules/@earendil-works/pi-ai/package.json', 'node_modules/@earendil-works/pi-tui/package.json', 'node_modules/playwright-core/package.json']) {
    requireCondition((await stat(join(runtime, file))).size > 0, `Missing runtime asset: ${file}`);
  }
  const browser = JSON.parse(await readFile(join(runtime, 'browser-runtime.json'), 'utf8'));
  requireCondition(browser.platform === 'darwin' && browser.arch === 'arm64' && typeof browser.executable === 'string' && !isAbsolute(browser.executable), 'Independent Chromium metadata mismatch');
  const browserRoot = join(runtime, 'browser-runtime');
  const chromium = resolve(browserRoot, browser.executable);
  assertContained(browserRoot, chromium);
  assertContained(browserRoot, await realpath(chromium));
  requireCondition((await stat(chromium)).size > 0, 'Independent Chromium executable missing');
  await command('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  const signature = await exec('/usr/bin/codesign', ['-dv', '--verbose=4', app]);
  requireCondition(signature.stderr.includes('Signature=adhoc'), 'Expected ad-hoc candidate signature');
  return { plist, info, runtimeInfo, files: await treeDigests(app) };
}

export function validateManifest(text: string, version: string, files: FileDigest[], parseYaml: (text: string) => any) {
  const manifest = parseYaml(text);
  const base = buildCnbDownloadBaseUrl('dlowapi/waven', `v${version}`);
  const archives = files.filter(file => /\.(zip|dmg)$/.test(file.name));
  requireCondition(manifest.version === version, 'Manifest version mismatch');
  requireCondition(Array.isArray(manifest.files) && manifest.files.length === 2, 'Manifest must have exactly ZIP and DMG');
  const expectedUrls = new Set(archives.map(file => base + encodeURIComponent(file.name)));
  const seen = new Set<string>();
  for (const entry of manifest.files) {
    requireCondition(expectedUrls.has(entry.url) && !seen.has(entry.url), `Wrong or duplicate CNB URL: ${entry.url}`);
    seen.add(entry.url);
    const file = archives.find(file => base + encodeURIComponent(file.name) === entry.url)!;
    requireCondition(entry.size === file.size && entry.sha512 === file.sha512, `Manifest size/SHA-512 mismatch: ${file.name}`);
  }
  const zip = archives.find(file => file.name.endsWith('.zip'))!;
  requireCondition(manifest.path === base + encodeURIComponent(zip.name) && manifest.sha512 === zip.sha512, 'Legacy path/sha512 must point to ZIP');
  requireCondition(manifest.releaseNotes === RELEASE_NOTES, 'Missing bilingual manual-update release notes');
  const parsed = parseUpdateManifestYaml(text, FEED_URL, false, 'arm64', 'darwin');
  const dmg = archives.find(file => file.name.endsWith('.dmg'))!;
  requireCondition(parsed?.preferredDownloadUrl === base + encodeURIComponent(dmg.name), 'Client parser did not select Apple Silicon DMG');
  return parsed;
}

export interface PrepareReleaseOptions {
  version: string;
  platform: string;
  arch: string;
  releaseDir: string;
  outputDir: string;
  root?: string;
  onlineBaseline?: string;
}

// Resolve nonexistent destinations through their nearest existing ancestor before
// creating anything. lstat distinguishes a missing path from a dangling symlink.
export async function assertSafeOutput(releaseDir: string, outputDir: string) {
  const candidate = await realpath(releaseDir);
  let ancestor = resolve(outputDir);
  const missing: string[] = [];
  while (true) {
    try {
      await lstat(ancestor);
      break;
    } catch (error: any) {
      if (error.code !== 'ENOENT') throw error;
      missing.unshift(basename(ancestor));
      ancestor = dirname(ancestor);
    }
  }
  const destination = resolve(await realpath(ancestor), ...missing);
  for (const [boundary, target] of [[resolve(releaseDir), resolve(outputDir)], [candidate, destination]]) {
    const rel = relative(boundary, target);
    requireCondition(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel), 'Output resolves inside artifact directory');
  }
}

// Each invocation owns a fresh directory: never overwrite other files or old
// evidence. A running record also makes interruptions distinguishable from pass.
export async function withReleaseAttempt<T>(options: PrepareReleaseOptions, validate: (statusPath: string, previousReceiptPath: string) => Promise<T>): Promise<T> {
  await assertSafeOutput(options.releaseDir, options.outputDir);
  await mkdir(options.outputDir, { recursive: true });
  await assertSafeOutput(options.releaseDir, options.outputDir);
  const attemptDir = await mkdtemp(join(options.outputDir, '.release-attempt-'));
  const statusPath = join(attemptDir, 'status.json');
  const attempt = {
    schemaVersion: 1, startedAt: new Date().toISOString(),
    version: options.version, releaseDir: resolve(options.releaseDir),
    receiptPath: join(resolve(options.outputDir), 'release-record.json'),
  };
  await writeFile(statusPath, JSON.stringify({ ...attempt, status: 'running' }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  async function finish(status: 'passed' | 'failed', error?: unknown) {
    const temporary = join(attemptDir, 'status.tmp');
    await writeFile(temporary, JSON.stringify({ ...attempt, status, finishedAt: new Date().toISOString(),
      ...(error === undefined ? {} : { error: error instanceof Error ? error.message : String(error) }),
    }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, statusPath);
  }
  const previousReceiptPath = join(attemptDir, 'previous-release-record.json');
  try {
    try {
      const info = await lstat(attempt.receiptPath);
      requireCondition(info.isFile() && !info.isSymbolicLink(), 'Refusing unrelated release receipt');
      const previous = JSON.parse(await readFile(attempt.receiptPath, 'utf8'));
      requireCondition(previous.schemaVersion === 1 && previous.status === 'candidate-validated-manual-acceptance-required'
        && typeof previous.sourceSha === 'string' && /^[a-f0-9]{40}$/.test(previous.sourceSha)
        && typeof previous.lockfile?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(previous.lockfile.sha256)
        && Array.isArray(previous.artifacts), 'Refusing unrelated release receipt');
      await rename(attempt.receiptPath, previousReceiptPath);
    } catch (error: any) {
      if (error.code !== 'ENOENT') throw error;
    }
    const result = await validate(statusPath, previousReceiptPath);
    await finish('passed');
    return result;
  } catch (error) {
    await finish('failed', error);
    throw error;
  }
}

export function baselineVersion(text: string, candidate: string) {
  const live = parseUpdateManifestYaml(text, FEED_URL, false, 'arm64', 'darwin');
  requireCondition(live?.preferredDownloadUrl, 'Cannot read the existing Mac download');
  requireCondition(compareSemver(candidate, live.version) > 0, 'Release must be newer than the live Mac version');
  return live.version;
}

export async function prepareRelease(options: PrepareReleaseOptions) {
  return withReleaseAttempt(options, (statusPath, previousReceiptPath) => validateRelease(options, statusPath, previousReceiptPath));
}

async function validateRelease(options: PrepareReleaseOptions, attemptStatusPath: string, previousReceiptPath: string) {
  requireCondition(process.platform === 'darwin' && process.arch === 'arm64', 'Native validation requires Darwin/arm64');
  requireCondition(options.platform === 'mac' && options.arch === 'arm64', 'Only mac/arm64 full releases are supported');
  requireCondition(!process.env.DLOW_UPDATE_FEED_URL, 'Unset DLOW_UPDATE_FEED_URL before validating embedded configuration');
  const root = resolve(options.root ?? projectRoot);
  const releaseDir = resolve(options.releaseDir);
  const outputDir = resolve(options.outputDir);
  const outputRelative = relative(releaseDir, outputDir);
  requireCondition(outputRelative.startsWith(`..${sep}`) || outputRelative === '..' || isAbsolute(outputRelative), 'Output must be outside artifact directory');
  // No credentials or remote writes are accepted by this command. The baseline is an anonymous snapshot taken separately.
  const snapshot = resolve(options.onlineBaseline ?? join(root, '.local/release-baseline/electron-mac.yml'));
  const feedBytes = await readFile(snapshot);
  const onlineHash = createHash('sha256').update(feedBytes).digest('hex');
  requireCondition(onlineHash === baselineHash, 'Online baseline changed or snapshot invalid; review concurrent release before proceeding');
  const liveVersion = baselineVersion(feedBytes.toString('utf8'), options.version);
  const sourceSha = await command('git', ['rev-parse', 'HEAD'], root);
  const dirty = await command('git', ['status', '--porcelain', '--untracked-files=normal'], root);
  requireCondition(!dirty, `Release source is not clean: ${dirty}`);
  const nodeVersion = await command('node', ['--version']);
  const bunVersion = await command(process.execPath, ['--version']);
  requireCondition(nodeVersion === 'v22.22.0' && bunVersion === '1.3.14', `Toolchain mismatch: Node ${nodeVersion}, Bun ${bunVersion}`);
  const before = await inspectArtifacts(releaseDir, options.version);
  const lock = await digestFile(join(root, 'bun.lock'));
  const app = join(releaseDir, 'mac-arm64/Waven.app');
  const expanded = await inspectBundle(app, root, options.version);
  validateProvenance(expanded.info.releaseProvenance, sourceSha, lock.sha256);
  const receiptPath = join(outputDir, 'release-record.json');
  try {
    const previous = JSON.parse(await readFile(previousReceiptPath, 'utf8'));
    requireCondition(previous.sourceSha === sourceSha && previous.lockfile.sha256 === lock.sha256, 'Previous receipt belongs to different source or lockfile');
    assertUnchanged(previous.artifacts, before);
  } catch (error: any) {
    if (error.code !== 'ENOENT') throw error;
  }
  const dmgPath = join(releaseDir, `Waven-${options.version}-mac-arm64.dmg`);
  const zipPath = join(releaseDir, `Waven-${options.version}-mac-arm64.zip`);
  await command('/usr/bin/hdiutil', ['verify', dmgPath]);
  await command('/usr/bin/unzip', ['-tq', zipPath]);
  await preflightZip(zipPath, root);
  const appSize = expanded.files.length;
  await assertSafeOutput(releaseDir, outputDir);
  const free = await statfs(outputDir);
  const bundleBytes = (await Promise.all(expanded.files.filter(row => !row.link).map(row => stat(join(app, row.path))))).reduce((sum, item) => sum + item.size, 0);
  requireCondition(free.bavail * free.bsize > bundleBytes + 1024 ** 3, `Insufficient space for isolated ZIP extraction plus 1 GiB reserve (${appSize} bundle entries)`);
  await mkdir(outputDir, { recursive: true });
  const scratch = await mkdtemp(join(outputDir, '.verify-'));
  // macOS can refuse mount points on external volumes with ownership disabled.
  // Keep extraction on the selected data volume, and mount under a private local directory.
  const mount = await mkdtemp('/private/tmp/waven-dmg-');
  const zipRoot = join(scratch, 'zip');
  let mounted = false;
  try {
    await command('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, dmgPath]);
    mounted = true;
    const dmgBundle = await inspectBundle(join(mount, 'Waven.app'), root, options.version);
    requireCondition(JSON.stringify(dmgBundle.files) === JSON.stringify(expanded.files), 'DMG application bytes differ from expanded candidate');
    await mkdir(zipRoot);
    await command('/usr/bin/ditto', ['-x', '-k', zipPath, zipRoot]);
    const zipBundle = await inspectBundle(join(zipRoot, 'Waven.app'), root, options.version);
    requireCondition(JSON.stringify(zipBundle.files) === JSON.stringify(expanded.files), 'ZIP application bytes differ from expanded candidate');
  } finally {
    if (mounted) await command('/usr/bin/hdiutil', ['detach', mount]);
    await rmdir(mount);
    await rm(scratch, { recursive: true, force: true });
  }
  const generatedRoot = await mkdtemp(join(outputDir, '.prepare-'));
  try {
  const feed = await prepareUpdateFeed({ releaseDir, outputDir: generatedRoot, version: options.version, platform: 'mac', downloadBaseUrl: buildCnbDownloadBaseUrl('dlowapi/waven', `v${options.version}`), notes: RELEASE_NOTES, allowMissingBlockmap: false });
  requireCondition(feed.feedFiles.length === 1 && basename(feed.feedFiles[0]) === 'electron-mac.yml', 'Only Mac manifest is allowed');
  const { yaml } = tools(root);
  validateManifest(await readFile(feed.feedFiles[0], 'utf8'), options.version, before, text => yaml.load(text));
  const expectedUploads = before.map(file => join(releaseDir, file.name)).sort();
  requireCondition(JSON.stringify([...feed.uploadAssets].sort()) === JSON.stringify(expectedUploads), 'Upload plan omitted or added candidate files');
  assertUnchanged(before, await inspectArtifacts(releaseDir, options.version));
  const manifest = await digestFile(feed.feedFiles[0]);
  const checksums = await digestFile(feed.checksumFile);
  const record = {
    schemaVersion: 1, status: 'candidate-validated-manual-acceptance-required', readyForPhaseB: false,
    attempt: { id: basename(dirname(attemptStatusPath)), statusPath: resolve(attemptStatusPath) },
    version: options.version, tag: `v${options.version}`, platform: 'mac', arch: 'arm64',
    sourceSha, buildProvenance: expanded.info.releaseProvenance,
    dependencyReproducibility: 'Root lockfile recorded; staging production install is not frozen to the root lockfile.',
    lockfile: { path: join(root, 'bun.lock'), sha256: lock.sha256 },
    tools: { node: nodeVersion, bun: bunVersion, macOS: await command('/usr/bin/sw_vers', ['-productVersion']) },
    recordedAt: new Date().toISOString(), artifactBuildTime: (await stat(app)).mtime.toISOString(),
    releaseDir, manifest: { path: feed.feedFiles[0], ...manifest },
    onlineBaseline: { path: snapshot, version: liveVersion, sha256: onlineHash },
    artifacts: before, checksumFile: { path: feed.checksumFile, ...checksums }, uploadPlan: feed.uploadPlanFile,
    checks: { archiveIntegrity: 'pass', extractedAppIdentity: 'pass', coreFileEquality: 'pass', adHocIntegrity: 'pass', clientRouting: 'pass', gatekeeperFirstOpen: 'not-tested', finderInstall: 'not-tested', upgrade051: 'not-tested', realModel: 'not-tested', publicDownload: 'phase-B-not-tested' },
  };
  const receiptTemp = join(generatedRoot, 'release-record.json');
  await writeFile(receiptTemp, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await rename(receiptTemp, receiptPath);
  return { receiptPath, receiptSha256: (await digestFile(receiptPath)).sha256, record };
  } catch (error) {
    await rm(generatedRoot, { recursive: true, force: true });
    throw error;
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      version: { type: 'string' }, platform: { type: 'string' }, arch: { type: 'string' },
      'release-dir': { type: 'string' }, 'output-dir': { type: 'string' }, 'online-baseline': { type: 'string' },
    }, strict: true });
    for (const name of ['version', 'platform', 'arch', 'release-dir', 'output-dir'] as const) requireCondition(values[name], `Missing --${name}`);
    const result = await prepareRelease({ version: values.version!, platform: values.platform!, arch: values.arch!, releaseDir: values['release-dir']!, outputDir: values['output-dir']!, onlineBaseline: values['online-baseline'] });
    console.log(JSON.stringify({ record: result.receiptPath, sha256: result.receiptSha256, status: result.record.status, readyForPhaseB: false }, null, 2));
  } catch (error) {
    console.error(`Release preparation failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
