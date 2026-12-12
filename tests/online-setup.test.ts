import { test, expect } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { releasePin } from '../scripts/build-online-setup';
test('online installers pin only the final versioned offline payload', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'waven-pin-'));
  try {
    const name = 'Waven-0.5.0-win-x64.exe',
      file = join(dir, name);
    const base = 'https://example.org/releases/0.5.0';
    await writeFile(file, 'fixture');
    expect(await releasePin(file, base)).toEqual({
      version: '0.5.0',
      platform: 'win-x64',
      url: base + '/' + name,
      bytes: 7,
      hash: createHash('sha256').update('fixture').digest('hex'),
    });
    for (const bad of [
      'http://example.org',
      base + '?token=bad',
      base + '#version',
      'https://user@example.org',
      'http://127.0.0.1:2222/',
    ])
      await expect(releasePin(file, bad)).rejects.toThrow('HTTPS');
    for (const bad of [
      'Waven Preview-0.5.0-win-x64.exe',
      'Waven-0.5.0-win-x64.zip',
      'Waven-Setup-0.5.0-win-x64.exe',
      'Waven-latest-mac-arm64.dmg',
    ])
      await expect(releasePin(join(dir, bad), base)).rejects.toThrow('versioned');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
