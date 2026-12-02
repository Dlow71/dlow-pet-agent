import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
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
  feedFiles: string[];
  uploadAssets: string[];
  checksumFile: string;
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
  if (parsed.protocol !== 'https:' && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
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
  const [sha512, sha256] = await Promise.all([
    hashFile(filePath, 'sha512', 'base64'),
    hashFile(filePath, 'sha256', 'hex'),
  ]);
  const blockmapCandidate = `${filePath}.blockmap`;
  const hasBlockmap = existsSync(blockmapCandidate);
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

  const feedFiles: string[] = [];
  const uploadAssetSet = new Set<string>();
  const checksumRows: string[] = [];

  await mkdir(outputDir, { recursive: true });

  if (platform === 'all' || platform === 'win') {
    const winInstallers = entries
      .filter((name) => name.endsWith('.exe') && matchesVersion(name, options.version) && !name.includes('Preview'))
      .sort();
    const fallbackWin = winInstallers.length
      ? winInstallers
      : entries.filter((name) => name.endsWith('.exe') && matchesVersion(name, options.version)).sort();

    if (fallbackWin.length) {
      const inspected: FeedFileEntry[] = [];
      for (const name of fallbackWin) {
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
      const outPath = join(outputDir, 'electron.yml');
      await writeFile(outPath, yaml, 'utf8');
      feedFiles.push(outPath);
    } else if (platform === 'win') {
      throw new Error(`No Windows .exe installer found for version ${options.version} in ${releaseDir}`);
    }
  }

  if (platform === 'all' || platform === 'mac') {
    const macZips = entries
      .filter((name) => name.endsWith('.zip') && matchesVersion(name, options.version) && !name.includes('Preview'))
      .sort();
    const macDmgs = entries
      .filter((name) => name.endsWith('.dmg') && matchesVersion(name, options.version) && !name.includes('Preview'))
      .sort();
    const fallbackZips = macZips.length
      ? macZips
      : entries.filter((name) => name.endsWith('.zip') && matchesVersion(name, options.version)).sort();
    const fallbackDmgs = macDmgs.length
      ? macDmgs
      : entries.filter((name) => name.endsWith('.dmg') && matchesVersion(name, options.version)).sort();

    if (fallbackZips.length || fallbackDmgs.length) {
      const inspected: FeedFileEntry[] = [];
      for (const name of fallbackZips) {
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
      for (const name of fallbackDmgs) {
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
      const outPath = join(outputDir, 'electron-mac.yml');
      await writeFile(outPath, yaml, 'utf8');
      feedFiles.push(outPath);
    } else if (platform === 'mac') {
      throw new Error(`No macOS .zip or .dmg installer found for version ${options.version} in ${releaseDir}`);
    }
  }

  if (!feedFiles.length) {
    throw new Error(
      `No matching Electron installers found for version ${options.version} in ${releaseDir}`,
    );
  }

  const checksumFile = join(outputDir, 'SHA256SUMS.txt');
  await writeFile(checksumFile, `${checksumRows.join('\n')}\n`, 'utf8');

  return {
    version: options.version,
    feedFiles,
    uploadAssets: [...uploadAssetSet],
    checksumFile,
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      'cnb-repo': { type: 'string' },
      tag: { type: 'string' },
      'download-base-url': { type: 'string' },
      version: { type: 'string' },
      'release-dir': { type: 'string', default: 'apps/desktop/release' },
      'output-dir': { type: 'string', default: '.local/update-feed' },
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

  const result = await prepareUpdateFeed({
    releaseDir: values['release-dir']!,
    outputDir: values['output-dir']!,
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
}
