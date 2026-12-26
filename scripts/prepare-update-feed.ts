import { createHash } from 'node:crypto';
import { packageStorage } from './build-storage';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

export interface FeedFileEntry {
  filename: string;
  absolutePath: string;
  url: string;
  sha512: string;
  sha256: string;
  size: number;
  blockmapPath?: string;
}

export interface PrepareFeedOptions {
  releaseDir: string;
  outputDir: string;
  downloadBaseUrl: string;
  version: string;
  notes?: string;
  platform?: 'win' | 'mac' | 'all';
  allowMissingBlockmap?: boolean;
  releaseDate?: string;
}

export interface PrepareFeedResult {
  version: string;
  directory: string;
  feedFiles: string[];
  uploadAssets: string[];
  checksumFile: string;
  uploadPlanFile: string;
}

function hashFile(filePath: string, algorithm: 'sha512' | 'sha256', encoding: 'base64' | 'hex'): Promise<string> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash(algorithm);
    const stream = createReadStream(filePath);
    stream.on('error', rejectHash);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolveHash(hash.digest(encoding)));
  });
}

export function buildCnbDownloadBaseUrl(cnbRepo: string, tag: string): string {
  const repo = cnbRepo.trim().replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(repo)) {
    throw new Error(`Invalid CNB repository path: ${cnbRepo}`);
  }
  const cleanTag = tag.trim();
  if (!cleanTag) throw new Error('Tag is required when using --cnb-repo');
  return `https://cnb.cool/${repo}/-/releases/download/${encodeURIComponent(cleanTag)}/`;
}

export function normalizeDownloadBaseUrl(raw: string): string {
  const parsed = new URL(raw.trim());
  const localHttp = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if ((parsed.protocol !== 'https:' && !localHttp) || parsed.username || parsed.password) {
    throw new Error('Download base URL must use HTTPS');
  }
  if (!parsed.pathname.endsWith('/')) parsed.pathname += '/';
  parsed.search = '';
  parsed.hash = '';
  return parsed.href;
}

function yamlQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function formatElectronUpdateYaml(input: {
  version: string;
  files: FeedFileEntry[];
  primary: FeedFileEntry;
  releaseDate: string;
  notes?: string;
}): string {
  const lines: string[] = [`version: ${input.version}`, 'files:'];
  for (const file of input.files) {
    lines.push(`  - url: ${file.url}`);
    lines.push(`    sha512: ${file.sha512}`);
    lines.push(`    size: ${file.size}`);
  }
  lines.push(`path: ${input.primary.url}`);
  lines.push(`sha512: ${input.primary.sha512}`);
  const trimmedNotes = input.notes?.trim();
  if (trimmedNotes) {
    lines.push('releaseNotes: |-');
    for (const noteLine of trimmedNotes.replace(/\r\n/g, '\n').split('\n')) {
      lines.push(`  ${noteLine}`);
    }
  }
  lines.push(`releaseDate: ${yamlQuote(input.releaseDate)}`);
  return `${lines.join('\n')}\n`;
}

async function inspectArtifact(
  filePath: string,
  downloadBaseUrl: string,
  requireBlockmap: boolean,
): Promise<FeedFileEntry> {
  const filename = basename(filePath);
  const info = await stat(filePath);
  if (!info.isFile() || info.size === 0) throw new Error(`Empty or invalid installer: ${filename}`);
  const [sha512, sha256] = await Promise.all([
    hashFile(filePath, 'sha512', 'base64'),
    hashFile(filePath, 'sha256', 'hex'),
  ]);
  const blockmapCandidate = `${filePath}.blockmap`;
  const hasBlockmap = existsSync(blockmapCandidate);
  if (hasBlockmap && (!(await stat(blockmapCandidate)).isFile() || (await stat(blockmapCandidate)).size === 0)) {
    throw new Error(`Empty or invalid blockmap file: ${basename(blockmapCandidate)}`);
  }
  if (requireBlockmap && !hasBlockmap) {
    throw new Error(
      `Missing blockmap file: ${basename(blockmapCandidate)}. Keep blockmaps next to installers for differential updates, or pass --allow-missing-blockmap.`,
    );
  }
  const url = `${downloadBaseUrl}${encodeURIComponent(filename)}`;
  return {
    filename,
    absolutePath: filePath,
    url,
    sha512,
    sha256,
    size: info.size,
    ...(hasBlockmap ? { blockmapPath: blockmapCandidate } : {}),
  };
}

function matchesVersion(filename: string, version: string): boolean {
  return filename.includes(`-${version}-`) || filename.includes(`-${version}.`);
}

export async function prepareUpdateFeed(options: PrepareFeedOptions): Promise<PrepareFeedResult> {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(options.version)) {
    throw new Error(`Invalid SemVer version: ${options.version}`);
  }
  const downloadBaseUrl = normalizeDownloadBaseUrl(options.downloadBaseUrl);
  const releaseDir = resolve(options.releaseDir);
  const outputDir = resolve(options.outputDir);
  const platform = options.platform ?? 'all';
  const releaseDate = options.releaseDate ?? new Date().toISOString();
  const entries = await readdir(releaseDir);

  const manifests = new Map<string, string>();
  const uploadAssetSet = new Set<string>();
  const checksumRows: string[] = [];

  const escapedVersion = options.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function officialArtifacts(extension: 'exe' | 'zip' | 'dmg'): string[] {
    const os = extension === 'exe' ? 'win' : 'mac';
    const pattern = new RegExp(`^(?:Waven|DLOWAPI)-${escapedVersion}-${os}-(?:x64|arm64|ia32|universal)\\.${extension}$`);
    const candidates = entries.filter(name => name.endsWith(`.${extension}`) && matchesVersion(name, options.version));
    const official = candidates.filter(name => pattern.test(name)).sort();
    if (candidates.length && !official.length) {
      throw new Error(`No official Waven ${os} installer found. Preview or unknown installers cannot be published: ${candidates.join(', ')}`);
    }
    return official;
  }

  if (platform === 'all' || platform === 'win') {
    const winInstallers = officialArtifacts('exe');

    if (winInstallers.length) {
      const inspected: FeedFileEntry[] = [];
      for (const name of winInstallers) {
        const entry = await inspectArtifact(
          join(releaseDir, name),
          downloadBaseUrl,
          !options.allowMissingBlockmap,
        );
        inspected.push(entry);
        uploadAssetSet.add(entry.absolutePath);
        if (entry.blockmapPath) uploadAssetSet.add(entry.blockmapPath);
        checksumRows.push(`${entry.sha256}  ${entry.filename}`);
      }
      const yaml = formatElectronUpdateYaml({
        version: options.version,
        files: inspected,
        primary: inspected[0],
        releaseDate,
        notes: options.notes,
      });
      manifests.set('electron.yml', yaml);
    } else if (platform === 'win') {
      throw new Error(`No Windows .exe installer found for version ${options.version} in ${releaseDir}`);
    }
  }

  if (platform === 'all' || platform === 'mac') {
    const macZips = officialArtifacts('zip');
    const macDmgs = officialArtifacts('dmg');

    if (macZips.length || macDmgs.length) {
      const inspected: FeedFileEntry[] = [];
      for (const name of macZips) {
        const entry = await inspectArtifact(
          join(releaseDir, name),
          downloadBaseUrl,
          !options.allowMissingBlockmap,
        );
        inspected.push(entry);
        uploadAssetSet.add(entry.absolutePath);
        if (entry.blockmapPath) uploadAssetSet.add(entry.blockmapPath);
        checksumRows.push(`${entry.sha256}  ${entry.filename}`);
      }
      for (const name of macDmgs) {
        const entry = await inspectArtifact(join(releaseDir, name), downloadBaseUrl, false);
        inspected.push(entry);
        uploadAssetSet.add(entry.absolutePath);
        if (entry.blockmapPath) uploadAssetSet.add(entry.blockmapPath);
        checksumRows.push(`${entry.sha256}  ${entry.filename}`);
      }
      const yaml = formatElectronUpdateYaml({
        version: options.version,
        files: inspected,
        primary: inspected[0],
        releaseDate,
        notes: options.notes,
      });
      manifests.set('electron-mac.yml', yaml);
    } else if (platform === 'mac') {
      throw new Error(`No macOS .zip or .dmg installer found for version ${options.version} in ${releaseDir}`);
    }
  }

  if (!manifests.size) {
    throw new Error(
      `No matching Electron installers found for version ${options.version} in ${releaseDir}`,
    );
  }

  // Validate all platforms first. Each invocation gets a fresh directory so an
  // old platform's announcement can never leak into this release's upload list.
  await mkdir(outputDir, { recursive: true });
  const directory = await mkdtemp(join(outputDir, `${options.version}-`));
  const feedFiles: string[] = [];
  for (const [name, yaml] of manifests) {
    const file = join(directory, name);
    await writeFile(file, yaml, 'utf8');
    feedFiles.push(file);
  }
  const checksumFile = join(directory, 'SHA256SUMS.txt');
  await writeFile(checksumFile, `${checksumRows.join('\n')}\n`, 'utf8');
  const uploadPlanFile = join(directory, 'upload-plan.json');
  await writeFile(uploadPlanFile, JSON.stringify({
    version: options.version,
    uploadAssets: [...uploadAssetSet],
    feedFiles,
    checksumFile,
  }, null, 2) + '\n', 'utf8');

  return {
    version: options.version,
    directory,
    feedFiles,
    uploadAssets: [...uploadAssetSet],
    checksumFile,
    uploadPlanFile,
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      'cnb-repo': { type: 'string' },
      tag: { type: 'string' },
      'download-base-url': { type: 'string' },
      version: { type: 'string' },
      'release-dir': { type: 'string' },
      'output-dir': { type: 'string' },
      'notes-file': { type: 'string' },
      notes: { type: 'string' },
      platform: { type: 'string', default: 'all' },
      'allow-missing-blockmap': { type: 'boolean', default: false },
    },
    strict: true,
  });

  const pkg = JSON.parse(await readFile(resolve('apps/desktop/package.json'), 'utf8')) as {
    version: string;
  };
  const version = values.version ?? pkg.version;
  const tag = values.tag ?? `v${version}`;
  const downloadBaseUrl = values['download-base-url']
    ? values['download-base-url']
    : values['cnb-repo']
      ? buildCnbDownloadBaseUrl(values['cnb-repo'], tag)
      : '';
  if (!downloadBaseUrl) {
    throw new Error(
      'Required: --cnb-repo <owner/repo> [--tag vX.Y.Z] OR --download-base-url <https://...>',
    );
  }
  const notes = values['notes-file']
    ? await readFile(resolve(values['notes-file']), 'utf8')
    : values.notes;
  const platform = values.platform as 'win' | 'mac' | 'all';
  if (!['win', 'mac', 'all'].includes(platform)) {
    throw new Error('--platform must be win, mac, or all');
  }

  const storage = values['release-dir'] && values['output-dir']
    ? undefined
    : packageStorage(resolve(import.meta.dir, '..'));
  const result = await prepareUpdateFeed({
    releaseDir: values['release-dir'] ?? storage?.output(true, false) ?? 'apps/desktop/release',
    outputDir: values['output-dir'] ?? storage?.feed ?? '.local/update-feed',
    downloadBaseUrl,
    version,
    notes,
    platform,
    allowMissingBlockmap: values['allow-missing-blockmap'],
  });

  console.log(`\nPrepared Electron update feed for v${result.version}\n`);
  console.log('1) Upload these large files to CNB Release (and backup to GitHub Release):');
  for (const file of result.uploadAssets) console.log(`   - ${file}`);
  console.log('\n2) Sync these tiny manifest files to your server HTTPS update directory:');
  for (const file of result.feedFiles) console.log(`   - ${file}`);
  console.log(`\nSHA-256 checksums written to: ${result.checksumFile}\n`);
  console.log(`Upload only files in this run's plan: ${result.uploadPlanFile}`);
}
