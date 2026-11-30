import { test, expect } from 'bun:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('one update manifest retains signed Windows and macOS artifacts and rejects ambiguous targets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dlow-release-'));
  try {
    const mac = join(root, 'DLOWAPI.app.tar.gz');
    const windows = join(root, 'DLOWAPI_0.3.1_x64-setup.exe');
    await writeFile(mac + '.sig', Buffer.from('fixture mac signature').toString('base64'));
    await writeFile(windows + '.sig', Buffer.from('fixture windows signature').toString('base64'));
    const output = join(root, 'latest.json');
    const run = (args: string[]) => spawnSync(process.execPath, [resolve('scripts/release-manifest.ts'), '--version', '0.3.1', '--tag', 'v0.3.1', '--output', output, ...args], { encoding: 'utf8', windowsHide: true });
    const result = run(['--asset', mac, '--platform', 'darwin-aarch64', '--asset', windows, '--platform', 'windows-x86_64']);
    expect(result.status).toBe(0);
    const manifest = JSON.parse(await readFile(output, 'utf8'));
    expect(Object.keys(manifest.platforms)).toEqual(['darwin-aarch64', 'windows-x86_64']);
    expect(manifest.platforms['windows-x86_64'].url).toContain('DLOWAPI_0.3.1_x64-setup.exe');
    expect(manifest.platforms['darwin-aarch64'].signature).toBe(Buffer.from('fixture mac signature').toString('base64'));
    expect(run(['--asset', windows]).status).not.toBe(0);
    expect(run(['--asset', windows, '--platform', 'darwin-aarch64']).status).not.toBe(0);
    expect(run(['--asset', mac, '--platform', 'darwin-aarch64', '--asset', mac, '--platform', 'darwin-aarch64']).status).not.toBe(0);
  } finally { await rm(root, { recursive: true, force: true }); }
});
