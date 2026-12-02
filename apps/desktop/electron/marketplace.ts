import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, lstatSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { join, resolve, relative, delimiter, posix } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Store } from './store';
import { atomicWrite, assert } from './util';
import { ARCHIVE_LIMITS, createPackageArchive, readPackageArchive, safePackagePath, verifyPackageDigest } from './package-archive';

type Resources = { extensions: string[]; skills: string[]; prompts: string[] };
export type PackageView = { id: string; name: string; version: string; description: string; source: string; path: string; sha256: string; enabled: boolean; resources: Resources; disabled: string[]; compatibility: string; permissions: string[]; changelog: string; diagnostics: string[]; category?: string };
const hostDependencies = new Set(['@earendil-works/pi-coding-agent', '@earendil-works/pi-agent-core', '@earendil-works/pi-ai', '@earendil-works/pi-tui', 'typebox', '@mariozechner/pi-coding-agent', '@mariozechner/pi-agent-core', '@mariozechner/pi-ai', '@mariozechner/pi-tui', '@sinclair/typebox']);
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
function url(value: string) { const u = new URL(value); assert(!u.username && !u.password && (u.protocol === 'https:' || u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)), 'Package URL must use HTTPS'); return u.toString(); }
export async function download(value: string, limit: number) {
  let target = url(value);
  const signal = AbortSignal.timeout(30000);
  let response: Response;
  for (let redirects = 0; ; redirects++) {
    response = await fetch(target, { signal, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    await response.body?.cancel();
    assert(redirects < 3, 'Package download exceeds redirect limit');
    const location = response.headers.get('location'); assert(location, 'Package redirect is missing a destination');
    const next = url(new URL(location, target).toString());
    // Local registry fixtures may use HTTP, but a remote/CDN hop must stay HTTPS.
    assert(new URL(next).protocol === 'https:' || new URL(target).protocol === 'http:', 'Package URL must use HTTPS');
    target = next;
  }
  assert(response.ok && response.body, 'Package download failed');
  const chunks: Buffer[] = []; let size = 0;
  for await (const part of response.body as any) { const chunk = Buffer.from(part); size += chunk.length; if (size > limit) { await response.body.cancel().catch(() => {}); throw new Error('Package download exceeds size limit'); } chunks.push(chunk); }
  return Buffer.concat(chunks);
}
function folderFiles(root: string, strict = false) {
  root = realpathSync(root); const files = new Map<string, Buffer>(); let size = 0, count = 0;
  const visit = (directory: string) => { for (const entry of readdirSync(directory)) {
    if (entry === '.git' || entry === 'node_modules') { assert(!strict, 'Forged packages must not contain .git or node_modules'); continue; }
    const path = join(directory, entry), stat = lstatSync(path), name = relative(root, path).split('\\').join('/'); safePackagePath(name);
    assert(!stat.isSymbolicLink(), 'Package links and special files are forbidden');
    assert(++count <= ARCHIVE_LIMITS.files, 'Package exceeds file count limit');
    if (stat.isDirectory()) visit(path); else { assert(stat.isFile() && stat.nlink === 1, 'Package links and special files are forbidden'); size += stat.size; assert(size <= ARCHIVE_LIMITS.expanded, 'Package exceeds expanded size limit'); files.set(name, readFileSync(path)); }
  } }; visit(root); return files;
}
export function inspectPackage(files: Map<string, Buffer>) {
  let manifest: any; try { manifest = JSON.parse(files.get('package.json')!.toString()); } catch { throw new Error('Invalid package.json'); }
  assert(manifest && typeof manifest.name === 'string' && /^(?:@[a-z0-9_-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(manifest.name) && manifest.name.length <= 214 && typeof manifest.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(manifest.version), 'Invalid package manifest');
  const explicit = Object.hasOwn(manifest, 'pi');
  assert(!explicit || manifest.pi && typeof manifest.pi === 'object' && !Array.isArray(manifest.pi), 'Pi package manifest is required');
  const resources: Resources = { extensions: [], skills: [], prompts: [] };
  for (const type of Object.keys(resources) as (keyof Resources)[]) {
    const paths = explicit ? manifest.pi[type] ?? [] : [...files.keys()].some(p => p.startsWith(type + '/')) ? [type] : [];
    assert(Array.isArray(paths) && paths.every(p => typeof p === 'string'), 'Invalid Pi resource manifest');
    for (const path of paths) {
      const clean = path.replace(/^\.\//, '').replace(/\/$/, ''); safePackagePath(clean.replace(/[?*]/g, 'x'));
      const glob = /[?*{[]/.test(clean);
      const matched = [...files.keys()].filter(file => file === clean || file.startsWith(clean + '/') || posix.matchesGlob(file, clean));
      assert(matched.length, 'Pi resource is missing');
      if (type === 'extensions') resources[type].push(...matched.filter(p => /\.(?:[cm]?js|ts)$/.test(p) && !p.endsWith('.d.ts') && (glob || files.has(clean) || /(?:^|\/)index\.(?:[cm]?js|ts)$/.test(p) || !explicit && posix.dirname(p) === 'extensions')));
      else if (type === 'skills') resources[type].push(...matched.filter(p => /(?:^|\/)SKILL\.md$/.test(p)).map(p => p.slice(0, -9)));
      else resources[type].push(...matched.filter(p => p.endsWith('.md')));
    }
    resources[type] = [...new Set(resources[type])];
  }
  assert(Object.values(resources).some(r => r.length), explicit ? 'Pi package has no loadable resources' : 'Pi package manifest or conventional loadable resources are required');
  for (const path of files.keys()) {
    assert(!/(?:^|\/)(?:\.npmrc|bunfig\.toml|\.yarnrc(?:\.yml)?)$/i.test(path), 'Package-manager configuration must not be shipped in a plugin');
    assert(!/(?:^|\/)(?:node_modules|\.git)(?:\/|$)/i.test(path) && !/\.(?:node|dll|exe|so|dylib|bat|cmd|ps1|sh)$/i.test(path) && !/(?:^|\/)binding\.gyp$/i.test(path), 'Only portable JavaScript packages are supported');
    for (const other of files.keys()) assert(path === other || !other.toLowerCase().startsWith(path.toLowerCase() + '/'), 'Conflicting package paths');
  }
  const code = [...files].filter(([p]) => /\.(?:[cm]?js|ts)$/.test(p)).map(([, b]) => b.toString()).join('\n');
  const tui = /(?:ui\.custom|renderCall|renderResult|setFooter|setHeader)/.test(code), desktop = /ui\.(?:select|confirm|input|editor|notify|setWidget|setStatus)|registerTool|registerCommand/.test(code);
  const permissions = ['Account-level JavaScript execution'];
  if (/node:(?:fs|child_process)|\b(?:write|edit|bash|exec)\b/.test(code)) permissions.push('Local files and commands');
  if (/\bfetch\b|node:(?:https?|net)/.test(code)) permissions.push('Network access');
  const dependencies = Object.fromEntries(Object.entries(manifest.dependencies ?? {}).filter(([name]) => !hostDependencies.has(name)));
  assert(Object.values(dependencies).every(v => typeof v === 'string' && /^[~^<>=*\d][\d\w.*^~<>=| +\-]*$/.test(v)), 'Only registry version dependencies are supported');
  assert(!manifest.optionalDependencies || !Object.keys(manifest.optionalDependencies).length, 'Optional dependencies require a prebundled package');
  return { manifest, resources, dependencies, permissions, compatibility: tui ? desktop ? 'desktop-partial' : 'tui-only' : 'desktop-full', changelog: files.get('CHANGELOG.md')?.toString().slice(0, 30000) ?? '', diagnostics: [...(manifest.scripts ? ['Lifecycle scripts are never executed'] : []), ...(tui ? ['Terminal-only rendering is unavailable in the desktop UI'] : [])] };
}

export class Marketplace {
  readonly agentDir: string; readonly packagesDir: string; readonly cacheDir: string;
  constructor(readonly store: Store, readonly resourcesDir: string, readonly progress: (phase: string) => void = () => {}, readonly registry = 'https://registry.npmjs.org') {
    this.agentDir = join(store.dataDir, 'pi-agent'); this.packagesDir = join(this.agentDir, 'packages'); this.cacheDir = join(this.agentDir, 'package-cache'); mkdirSync(this.packagesDir, { recursive: true }); mkdirSync(this.cacheDir, { recursive: true });
  }
  installed(): PackageView[] { return this.store.all('SELECT metadata FROM installed_packages ORDER BY name').map(r => JSON.parse(r.metadata)); }
  configureCurated(value: string) { this.store.set('curated_index_url', value ? url(value) : ''); }
  async discover(query = '', online = false) {
    const path = join(this.resourcesDir, 'marketplace', 'curated.json');
    let curated: any[] = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).packages : [];
    const remote = this.store.get('curated_index_url'); let diagnostic = '';
    if (remote) {
      const cached = join(this.cacheDir, 'curated.json');
      try { const bytes = await download(remote, 1024 * 1024); const index = JSON.parse(bytes.toString()); assert(Array.isArray(index.packages), 'Invalid curated index'); atomicWrite(cached, bytes); curated = [...curated, ...index.packages.map((p: any) => ({ ...p, remote: true }))]; }
      catch (e) { diagnostic = String(e); if (existsSync(cached)) curated = [...curated, ...JSON.parse(readFileSync(cached, 'utf8')).packages.map((p: any) => ({ ...p, remote: true }))]; }
    }
    const packages = curated.filter(p => `${p.name} ${p.description} ${p.category}`.toLowerCase().includes(query.toLowerCase()));
    if (online) {
      const body = JSON.parse((await download(`${this.registry}/-/v1/search?text=${encodeURIComponent('keywords:pi-package ' + query)}&size=30`, 2 * 1024 * 1024)).toString());
      packages.push(...(body.objects ?? []).map((item: any) => ({ ...item.package, source: `npm:${item.package.name}`, category: 'Community', downloads: item.downloads?.monthly ?? item.score?.detail?.popularity ?? null })));
    }
    return { packages, installed: this.installed(), diagnostic, curatedUrl: remote ?? '' };
  }
  async metadata(identifier: string) {
    const match = /^(?:npm:)?((?:@[a-z0-9_-]+\/)?[a-z0-9][a-z0-9._-]*)(?:@([\w.+-]+))?$/.exec(identifier);
    assert(match, 'Invalid npm package identifier');
    const value = JSON.parse((await download(`${this.registry}/${encodeURIComponent(match[1])}/${encodeURIComponent(match[2] ?? 'latest')}`, 2 * 1024 * 1024)).toString());
    assert(value.dist?.tarball && (value.dist.integrity || value.dist.sha256), 'Registry package checksum is required'); return value;
  }
  inspectFolder(directory: string) {
    const bytes = createPackageArchive(folderFiles(directory, true));
    const files = readPackageArchive(bytes), info = inspectPackage(files);
    this.assertForged(info);
    return { name: info.manifest.name as string, version: info.manifest.version as string, sha256: sha(bytes),
      files: [...files.keys()].sort(), compatibility: info.compatibility, permissions: info.permissions,
      preview: info.resources.extensions.map(path => files.get(path)?.toString('utf8') ?? '').join('\n').slice(0, 600) };
  }
  private assertForged(info: ReturnType<typeof inspectPackage>) {
    assert(!Object.keys(info.manifest.scripts ?? {}).length, 'Forged plugins must not contain lifecycle scripts');
    assert(!Object.keys(info.dependencies).length && Object.keys(info.manifest.peerDependencies ?? {}).every(name => hostDependencies.has(name)), 'Forged plugins require zero external dependencies');
    assert(info.compatibility === 'desktop-full', 'Forged plugins must support the desktop UI');
  }
  async install(source: string, expected?: { sha256?: string; integrity?: string; forged?: boolean }) {
    this.progress('Downloading'); let bytes: Buffer;
    if (source.startsWith('curated:')) {
      const { packages } = await this.discover(); const item = packages.find(p => p.name === source.slice(8)); assert(item, 'Curated package not found'); expected = { sha256: item.sha256, integrity: item.integrity };
      if (item.remote) { const cache = item.sha256 && /^[a-f\d]{64}$/i.test(item.sha256) ? join(this.cacheDir, `${item.sha256}.tgz`) : ''; bytes = cache && existsSync(cache) ? readFileSync(cache) : await download(item.tarball, ARCHIVE_LIMITS.compressed); }
      else { safePackagePath(item.tarball); bytes = readFileSync(join(this.resourcesDir, 'marketplace', item.tarball)); }
    } else if (source.startsWith('npm:')) { const meta = await this.metadata(source); expected = { sha256: meta.dist.sha256, integrity: meta.dist.integrity }; bytes = await download(meta.dist.tarball, ARCHIVE_LIMITS.compressed); }
    else if (/^https?:/.test(source)) bytes = await download(source, ARCHIVE_LIMITS.compressed);
    else if (lstatSync(source).isDirectory()) { bytes = createPackageArchive(folderFiles(source, expected?.forged)); expected ??= { sha256: sha(bytes) }; }
    else { assert(lstatSync(source).size <= ARCHIVE_LIMITS.compressed, 'Package exceeds compressed size limit'); bytes = readFileSync(source); }
    this.progress('Verifying'); verifyPackageDigest(bytes, expected);
    const files = readPackageArchive(bytes), info = inspectPackage(files); const digest = sha(bytes), id = sha(info.manifest.name).slice(0, 24);
    if (expected?.forged) this.assertForged(info);
    const prior = this.installed().find(p => p.id === id);
    const dest = join(this.packagesDir, `${id}-${digest.slice(0, 16)}`), stage = join(this.packagesDir, `.stage-${randomUUID()}`);
    if (prior?.sha256 === digest) return prior;
    assert(!existsSync(dest), 'Package destination already exists');
    this.progress('Extracting'); mkdirSync(stage);
    try {
      for (const [path, contents] of files) { mkdirSync(join(stage, path, '..'), { recursive: true }); writeFileSync(join(stage, path), contents, { flag: 'wx' }); }
      if (Object.keys(info.dependencies).length) await this.installDependencies(stage, info.manifest, info.dependencies);
      const record: PackageView = { id, name: info.manifest.name, version: info.manifest.version, description: String(info.manifest.description ?? ''), source, path: dest, sha256: digest, enabled: prior?.enabled ?? true, resources: info.resources, disabled: prior?.disabled.filter(p => Object.values(info.resources).flat().includes(p)) ?? [], compatibility: info.compatibility, permissions: info.permissions, changelog: info.changelog, diagnostics: info.diagnostics };
      atomicWrite(join(this.cacheDir, `${digest}.tgz`), bytes);
      renameSync(stage, dest);
      try { this.register([...this.installed().filter(p => p.id !== id), record]); } catch (e) { rmSync(dest, { recursive: true, force: true }); throw e; }
      if (prior) rmSync(prior.path, { recursive: true, force: true });
      return record;
    } finally { rmSync(stage, { recursive: true, force: true }); }
  }
  private async installDependencies(stage: string, manifest: any, dependencies: Record<string, unknown>) {
    const directories = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
    const bun = directories.map(p => join(p, process.platform === 'win32' ? 'bun.exe' : 'bun')).find(existsSync);
    const npm = directories.flatMap(p => [join(p, 'node_modules/npm/bin/npm-cli.js'), resolve(p, '../lib/node_modules/npm/bin/npm-cli.js')]).find(existsSync);
    assert(bun || npm, 'This package needs external dependencies. Install npm or Bun, or use a prebundled package.');
    writeFileSync(join(stage, 'package.json'), JSON.stringify({ ...manifest, dependencies, peerDependencies: {}, devDependencies: {}, scripts: {}, trustedDependencies: [] }));
    const executable = bun ?? join(this.resourcesDir, process.platform === 'win32' ? 'node.exe' : 'node');
    const args = bun ? ['install', '--ignore-scripts', '--production', '--no-progress'] : [npm!, 'install', '--ignore-scripts', '--omit=dev', '--omit=optional', '--no-audit', '--no-fund', '--package-lock=false'];
    await promisify(execFile)(executable, args, { cwd: stage, windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP } });
    // Package managers resolve dependencies; we only enforce the portable binary boundary.
    const scan = (path: string) => { for (const name of readdirSync(path)) { const child = join(path, name), stat = lstatSync(child); assert(!/\.(node|dll|exe|so|dylib)$/i.test(name), 'Native dependencies require a prebundled JavaScript package'); if (stat.isDirectory()) scan(child); else if (stat.isSymbolicLink()) assert(!relative(stage, realpathSync(child)).startsWith('..'), 'Dependency link escapes package'); } }; scan(stage);
    writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest));
  }
  private register(records: PackageView[]) {
    const path = join(this.agentDir, 'settings.json'), previous = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    const settings = previous ? JSON.parse(previous) : {}; const owned = new Set(this.installed().map(p => resolve(p.path)));
    settings.packages = [...(settings.packages ?? []).filter((p: any) => !owned.has(resolve(typeof p === 'string' ? p : p.source))), ...records.map(p => ({ source: p.path, ...Object.fromEntries(Object.entries(p.resources).map(([type, paths]) => [type, p.enabled ? (paths as string[]).filter(path => !p.disabled.includes(path)) : []])), themes: [] }))];
    atomicWrite(path, JSON.stringify(settings, null, 2));
    try { this.store.transaction(() => { this.store.run('DELETE FROM installed_packages'); for (const p of records) this.store.run('INSERT INTO installed_packages VALUES(?,?,?,?)', p.id, p.name, JSON.stringify(p), Date.now()); }); }
    catch (e) { if (previous !== undefined) atomicWrite(path, previous); else rmSync(path, { force: true }); throw e; }
  }
  change(id: string, action: string, resource?: string, value?: boolean) {
    const records = this.installed(), record = records.find(p => p.id === id); assert(record, 'Package is not installed');
    if (action === 'uninstall') { this.register(records.filter(p => p.id !== id)); rmSync(record.path, { recursive: true, force: true }); }
    else { if (action === 'toggle') record.enabled = value === true;
      else { assert(action === 'resource' && resource && Object.values(record.resources).flat().includes(resource), 'Invalid package resource'); record.disabled = [...record.disabled.filter(p => p !== resource), ...(value ? [] : [resource])]; }
      this.register(records);
    } return this.installed();
  }
  async update(id: string) { const record = this.installed().find(p => p.id === id); assert(record, 'Package is not installed'); assert(/^(curated:|npm:)/.test(record.source), 'Reimport local packages to update'); return this.install(record.source); }
}
