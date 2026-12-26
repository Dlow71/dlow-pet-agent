import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { buildPaths } from './build-storage';

const root = resolve(import.meta.dir, '..');
const output = join(buildPaths(root).resources, 'code-tools');
const local = join(buildPaths(root, []).resources, 'code-tools');
await mkdir(output, { recursive: true });
const arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : '';
const target =
  process.platform === 'darwin'
    ? `${arch}-apple-darwin`
    : process.platform === 'linux'
      ? `${arch}-unknown-linux-musl`
      : `${arch}-pc-windows-msvc`;
if (!arch || !['darwin', 'linux', 'win32'].includes(process.platform))
  throw new Error('Unsupported coding tools platform');
const manifests = [];
for (const tool of [
  {
    name: 'rg',
    repo: 'BurntSushi/ripgrep',
    version: '14.1.1',
    tag: '14.1.1',
    prefix: 'ripgrep-14.1.1',
  },
  { name: 'fd', repo: 'sharkdp/fd', version: '10.3.0', tag: 'v10.3.0', prefix: 'fd-v10.3.0' },
]) {
  const binaryName = `${tool.name}${process.platform === 'win32' ? '.exe' : ''}`;
  const metadata = join(output, `${tool.name}.json`);
  const binary = join(output, binaryName);
  const cache = existsSync(metadata) && existsSync(binary) ? output : local;
  const cached = join(cache, binaryName);
  const description = join(cache, `${tool.name}.json`);
  if (existsSync(description) && existsSync(cached)) {
    const saved = JSON.parse(await readFile(description, 'utf8'));
    const bytes = await readFile(cached);
    const sha256 = createHash('sha256')
      .update(bytes)
      .digest('hex');
    if (saved.version === tool.version && saved.target === target && saved.sha256 === sha256) {
      // Seed a fresh package only with the matching binary and its own notices.
      if (cache !== output) {
        await writeFile(binary, bytes, { mode: 0o755 });
        await writeFile(metadata, JSON.stringify(saved, null, 2));
        for (const name of await readdir(cache)) {
          if (name.startsWith(tool.name + '-') && /^(LICENSE|COPYING)/.test(name.slice(tool.name.length + 1)))
            await copyFile(join(cache, name), join(output, name));
        }
      }
      manifests.push(saved);
      continue;
    }
  }
  const extension = process.platform === 'win32' ? 'zip' : 'tar.gz';
  const url = `https://github.com/${tool.repo}/releases/download/${tool.tag}/${tool.prefix}-${target}.${extension}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`Cannot package ${tool.name}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const directory = await mkdtemp(join(tmpdir(), 'dlow-code-tools-'));
  try {
    const archive = join(directory, `archive.${extension}`);
    await writeFile(archive, bytes);
    // Git's tar treats drive letters as remote hosts and does not unpack ZIPs.
    const tar = process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar';
    execFileSync(tar, ['-xf', archive, '-C', directory], { windowsHide: true });
    const entries = await readdir(directory, { recursive: true });
    const found = entries.find((entry) => entry.split(/[\\/]/).at(-1) === binaryName);
    if (!found) throw new Error(`Missing ${binaryName} in upstream archive`);
    await copyFile(join(directory, found), binary);
    await chmod(binary, 0o755);
    for (const license of entries.filter((entry) =>
      /^LICENSE|^COPYING/.test(entry.split(/[\\/]/).at(-1) ?? ''),
    )) {
      await copyFile(
        join(directory, license),
        join(output, `${tool.name}-${license.split(/[\\/]/).at(-1)}`),
      );
    }
    const manifest = {
      ...tool,
      target,
      url,
      archiveSha256: createHash('sha256').update(bytes).digest('hex'),
      sha256: createHash('sha256')
        .update(await readFile(binary))
        .digest('hex'),
    };
    await writeFile(metadata, JSON.stringify(manifest, null, 2));
    manifests.push(manifest);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
console.log(
  `Bundled coding search tools: ${manifests.map((item) => `${item.name} ${item.version}`).join(', ')}.`,
);
