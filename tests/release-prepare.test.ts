import { afterAll, describe, expect, test } from 'bun:test';
import { cp, mkdtemp, mkdir, open, writeFile, rm, symlink, readFile, readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { baselineVersion, assertContained, assertNodeMatchesToolchain, assertSafeOutput, assertSafeTree, assertUnchanged, digestFile, FEED_URL, inspectArtifacts, prepareRelease, RELEASE_NOTES, validateBundleFacts, validateManifest, validateProvenance, validateZipEntries, withReleaseAttempt } from '../scripts/release-prepare';
import { buildCnbDownloadBaseUrl, prepareUpdateFeed } from '../scripts/prepare-update-feed';

const version = '0.6.0';
const prefix = `Waven-${version}-mac-arm64`;
const temporary: string[] = [];
afterAll(async () => { for (const path of temporary) await rm(path, { recursive: true, force: true }); });

test.skipIf(process.platform !== 'darwin' || process.arch !== 'arm64')('Node validation accepts signing changes, rejects re-signed code changes and preserves original files', async () => {
  const exec = promisify(execFile);
  const { stdout } = await exec('node', ['-p', 'process.execPath']);
  const trusted = stdout.trim();
  const root = await mkdtemp(join(tmpdir(), 'waven-node-signing-test-'));
  temporary.push(root);
  const candidate = join(root, 'node');
  await cp(trusted, candidate);
  await exec('/usr/bin/codesign', ['--force', '--sign', '-', '--options', 'runtime', '--entitlements', join(import.meta.dir, '../apps/desktop/electron/entitlements.mac.plist'), candidate]);
  const originalTrusted = await digestFile(trusted);
  const originalCandidate = await digestFile(candidate);
  expect(originalCandidate.sha256).not.toBe(originalTrusted.sha256);
  await assertNodeMatchesToolchain(candidate, trusted);
  expect(await digestFile(trusted)).toEqual(originalTrusted);
  expect(await digestFile(candidate)).toEqual(originalCandidate);
  const file = await open(candidate, 'r+');
  try {
    const byte = Buffer.alloc(1);
    await file.read(byte, 0, 1, 0x10000);
    byte[0] ^= 1;
    await file.write(byte, 0, 1, 0x10000);
  } finally { await file.close(); }
  await exec('/usr/bin/codesign', ['--force', '--sign', '-', candidate]);
  await expect(assertNodeMatchesToolchain(candidate, trusted)).rejects.toThrow('differs from trusted');
  expect(await digestFile(trusted)).toEqual(originalTrusted);
}, 60000);

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'waven-060-release-test-'));
  temporary.push(root);
  const artifacts = join(root, 'artifacts');
  const output = join(root, 'feeds');
  await mkdir(artifacts);
  await mkdir(join(artifacts, 'mac-arm64/Waven.app'), { recursive: true });
  for (const name of [`${prefix}.zip`, `${prefix}.dmg`, `${prefix}.zip.blockmap`, `${prefix}.dmg.blockmap`]) {
    await writeFile(join(artifacts, name), `Non-executable test fixture: ${name}`);
  }
  return { root, artifacts, output };
}

function facts() {
  return {
    plist: { CFBundleIdentifier: 'com.dlow.pet-agent', CFBundleName: 'Waven', CFBundleExecutable: 'Waven', CFBundleShortVersionString: version, CFBundleVersion: version },
    info: { version, preview: false, lite: false, updates: true, updateSigned: false, updateFeedUrl: FEED_URL },
    packaged: { version },
  };
}

const req = createRequire(import.meta.url);
const desktop = createRequire(req.resolve('../apps/desktop/package.json'));
const updater = createRequire(desktop.resolve('electron-updater/package.json'));
const yaml = updater('js-yaml');

async function generated() {
  const paths = await fixture();
  const files = await inspectArtifacts(paths.artifacts, version);
  const feed = await prepareUpdateFeed({ version, releaseDir: paths.artifacts, outputDir: paths.output, platform: 'mac', downloadBaseUrl: buildCnbDownloadBaseUrl('dlowapi/waven', `v${version}`), notes: RELEASE_NOTES });
  const text = await readFile(feed.feedFiles[0], 'utf8');
  return { ...paths, files, feed, text };
}

describe('strict local Mac release validation', () => {
  test('uses the version in the pinned Mac manifest and rejects equal, older or malformed candidates', async () => {
    const { text } = await generated();
    expect(baselineVersion(text, '0.7.0')).toBe(version);
    for (const v of [version, '0.5.1', '0.6.0-beta.2', 'bad']) {
      expect(() => baselineVersion(text, v)).toThrow('newer');
    }
    expect(() => baselineVersion('invalid', '0.7.0')).toThrow();
  });

  test('binds the artifact to its clean build-time source and lockfile', () => {
    const source = 'a'.repeat(40);
    const lock = 'b'.repeat(64);
    const provenance = { sourceSha: source, lockfileSha256: lock, nodeVersion: 'v22.22.0', bunVersion: '1.3.14', sourceClean: true };
    expect(() => validateProvenance(provenance, source, lock)).not.toThrow();
    expect(() => validateProvenance(undefined, source, lock)).toThrow('provenance');
    expect(() => validateProvenance({ ...provenance, sourceSha: 'c'.repeat(40) }, source, lock)).toThrow('another source');
    expect(() => validateProvenance({ ...provenance, lockfileSha256: 'c'.repeat(64) }, source, lock)).toThrow('another lockfile');
    expect(() => validateProvenance({ ...provenance, sourceClean: false }, source, lock)).toThrow('clean');
    expect(() => validateProvenance({ ...provenance, bunVersion: '1.3.13' }, source, lock)).toThrow('toolchain');
  });

  test('accepts exact official bundle facts', () => {
    const f = facts();
    expect(() => validateBundleFacts(version, version, version, f.plist, f.info, f.packaged, 'arm64')).not.toThrow();
  });

  for (const [key, wrong] of Object.entries({ preview: true, lite: true, updates: false, updateSigned: true, updateFeedUrl: null, version: '0.5.1' })) {
    test(`rejects embedded ${key} mismatch`, () => {
      const f = facts();
      expect(() => validateBundleFacts(version, version, version, f.plist, { ...f.info, [key]: wrong }, f.packaged, 'arm64')).toThrow();
    });
  }

  test('runtime environment cannot hide a missing embedded feed', () => {
    const previous = process.env.DLOW_UPDATE_FEED_URL;
    try {
      process.env.DLOW_UPDATE_FEED_URL = FEED_URL;
      const f = facts();
      expect(() => validateBundleFacts(version, version, version, f.plist, { ...f.info, updateFeedUrl: null }, f.packaged, 'arm64')).toThrow('updateFeedUrl');
    } finally {
      if (previous === undefined) delete process.env.DLOW_UPDATE_FEED_URL;
      else process.env.DLOW_UPDATE_FEED_URL = previous;
    }
  });

  test('rejects executable architecture and identity mismatches', () => {
    const f = facts();
    expect(() => validateBundleFacts(version, version, version, f.plist, f.info, f.packaged, 'x86_64')).toThrow('architecture');
    expect(() => validateBundleFacts(version, version, version, { ...f.plist, CFBundleIdentifier: 'com.dlow.pet-agent.electron-preview' }, f.info, f.packaged, 'arm64')).toThrow('Bundle ID');
    expect(() => validateBundleFacts(version, '0.5.1', version, f.plist, f.info, f.packaged, 'arm64')).toThrow('rootVersion');
    expect(() => validateBundleFacts(version, version, version, f.plist, f.info, { version: '0.5.1' }, 'arm64')).toThrow('packagedVersion');
  });

  for (const extra of ['Waven Preview-0.6.0-mac-arm64.dmg', 'Waven-0.5.1-mac-arm64.dmg', 'Waven-0.6.0-mac-x64.zip', 'debug.zip', 'Waven-0.6.0-win-x64.exe']) {
    test(`rejects mixed candidate ${extra}`, async () => {
      const { artifacts } = await fixture();
      await writeFile(join(artifacts, extra), 'fixture');
      await expect(inspectArtifacts(artifacts, version)).rejects.toThrow('Unexpected candidate');
    });
  }

  test('requires non-empty ZIP blockmap without bypass', async () => {
    const { artifacts } = await fixture();
    const map = join(artifacts, `${prefix}.zip.blockmap`);
    await writeFile(map, '');
    await expect(inspectArtifacts(artifacts, version)).rejects.toThrow('Empty');
    await rm(map);
    await expect(inspectArtifacts(artifacts, version)).rejects.toThrow('Missing required');
  });

  test('rejects symlinked archives and outbound bundle links', async () => {
    const { artifacts, root } = await fixture();
    const archive = join(artifacts, `${prefix}.dmg`);
    await rm(archive);
    await writeFile(join(root, 'outside.dmg'), 'fixture');
    await symlink(join(root, 'outside.dmg'), archive);
    await expect(inspectArtifacts(artifacts, version)).rejects.toThrow('linked artifact');
    await symlink(join(root, 'outside.dmg'), join(artifacts, 'mac-arm64/escape'));
    await expect(assertSafeTree(join(artifacts, 'mac-arm64'))).rejects.toThrow('escapes');
  });

  test('permits safe internal framework links', async () => {
    const { root } = await fixture();
    const app = join(root, 'Waven.app');
    await mkdir(join(app, 'Framework/Versions/A'), { recursive: true });
    await symlink('A', join(app, 'Framework/Versions/Current'));
    await assertSafeTree(app);
  });

  test('rejects traversal and outbound ZIP links before extraction', () => {
    for (const name of ['/tmp/evil', 'Waven.app/../../evil', '../Waven.app/file', 'Waven.app/..\\evil', 'other.app/file']) {
      expect(() => validateZipEntries([{ name }])).toThrow();
    }
    expect(() => validateZipEntries([{ name: 'Waven.app/link', link: '../../outside' }])).toThrow();
    expect(() => validateZipEntries([{ name: 'Waven.app/link', link: '/Applications' }])).toThrow();
    expect(() => validateZipEntries([{ name: 'Waven.app/link', link: 'C:/outside' }])).toThrow();
    expect(() => validateZipEntries([{ name: 'Waven.app/Contents/MacOS/Waven' }])).not.toThrow();
    expect(() => validateZipEntries([{ name: 'Waven.app/file' }, { name: 'Waven.app/file' }])).toThrow('Duplicate');
    expect(() => validateZipEntries([{ name: 'Waven.app/Contents/Framework/Versions/Current', link: 'A' }])).not.toThrow();
    expect(() => assertContained('/candidate', '/candidate-other/file')).toThrow();
  });

  test('rejects ZIP symlink parents regardless of order and normalized aliases', () => {
    const link = { name: 'Waven.app/a', link: '.' };
    for (const child of ['Waven.app/a/payload', 'Waven.app/./a/payload', 'Waven.app/a//payload']) {
      for (const entries of [[link, { name: child }], [{ name: child }, link]]) {
        expect(() => validateZipEntries(entries)).toThrow('symlink parent');
      }
    }
    // Each link is lexically contained, but b resolves through a to outside.
    const chain = [link, { name: 'Waven.app/a/b', link: '..' }, { name: 'Waven.app/a/b/payload' }];
    expect(() => validateZipEntries(chain)).toThrow('symlink parent');
    expect(() => validateZipEntries([link, { name: 'Waven.app/./a/' }])).toThrow('Duplicate');
    for (const alias of ['Waven.app/./file', 'Waven.app/file/']) {
      expect(() => validateZipEntries([{ name: 'Waven.app/file' }, { name: alias }])).toThrow('Duplicate');
    }
    expect(() => validateZipEntries([
      { name: 'Waven.app/Framework/Versions/A/binary' },
      { name: 'Waven.app/Framework/Versions/Current', link: 'A' },
      { name: 'Waven.app/Framework/binary', link: 'Versions/Current/binary' },
    ])).not.toThrow();
  });

  test('rejects output through candidate symlink before creating directories or evidence', async () => {
    const { root, artifacts } = await fixture();
    const alias = join(root, 'outside-alias');
    await symlink(artifacts, alias);
    const before = await readdir(artifacts);
    for (const outputDir of [artifacts, join(artifacts, 'new/deep'), alias, join(alias, 'new/deep')]) {
      await expect(prepareRelease({ version, platform: 'mac', arch: 'arm64', releaseDir: artifacts, outputDir })).rejects.toThrow('inside artifact');
      expect(await readdir(artifacts)).toEqual(before);
    }
    const safeAlias = join(root, 'safe-alias');
    const safe = join(root, 'safe');
    await mkdir(safe);
    await symlink(safe, safeAlias);
    await assertSafeOutput(artifacts, join(safeAlias, 'new/deep'));
    expect(await readdir(safe)).toEqual([]);
    const dangling = join(root, 'dangling');
    await symlink(join(artifacts, 'missing'), dangling);
    await expect(assertSafeOutput(artifacts, join(dangling, 'deep'))).rejects.toThrow();
    expect(await readdir(artifacts)).toEqual(before);
  });

  test('records a failed rerun independently without replacing prior success or unrelated files', async () => {
    const { artifacts, output } = await fixture();
    const options = { version, platform: 'mac', arch: 'arm64', releaseDir: artifacts, outputDir: output };
    const receiptPath = join(output, 'release-record.json');
    const receipt = JSON.stringify({ schemaVersion: 1, sourceSha: 'a'.repeat(40), lockfile: { sha256: 'b'.repeat(64) }, artifacts: [], status: 'candidate-validated-manual-acceptance-required', checks: { archiveIntegrity: 'pass' } });
    await withReleaseAttempt(options, async statusPath => {
      const attempts = (await readdir(output)).filter(name => name.startsWith('.release-attempt-'));
      expect(statusPath).toBe(join(output, attempts[0], 'status.json'));
      expect(JSON.parse(await readFile(statusPath, 'utf8')).status).toBe('running');
      await writeFile(receiptPath, receipt, { flag: 'wx' });
    });
    await writeFile(join(output, 'unrelated.txt'), 'keep me');
    // Enter the real prepareRelease path and fail before baseline/bundle work.
    await expect(prepareRelease({ ...options, platform: 'invalid' })).rejects.toThrow();
    await expect(readFile(receiptPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(output, 'unrelated.txt'), 'utf8')).toBe('keep me');
    const attempts = (await readdir(output)).filter(name => name.startsWith('.release-attempt-'));
    expect(attempts).toHaveLength(2);
    const statuses = await Promise.all(attempts.map(async name => JSON.parse(await readFile(join(output, name, 'status.json'), 'utf8'))));
    expect(statuses.map(status => status.status).sort()).toEqual(['failed', 'passed']);
    const failedIndex = statuses.findIndex(status => status.status === 'failed');
    expect(await readFile(join(output, attempts[failedIndex], 'previous-release-record.json'), 'utf8')).toBe(receipt);
    const failed = statuses[failedIndex];
    expect(failed.receiptPath).toBe(receiptPath);
    expect(failed.error).toBeTruthy();
    expect(failed.finishedAt).toBeTruthy();
    // Repeated failures append evidence instead of clobbering earlier attempts.
    await expect(withReleaseAttempt(options, async () => { throw new Error('later failure'); })).rejects.toThrow('later failure');
    for (const name of attempts) {
      const current = JSON.parse(await readFile(join(output, name, 'status.json'), 'utf8'));
      expect(statuses).toContainEqual(current);
    }
    expect((await readdir(output)).filter(name => name.startsWith('.release-attempt-'))).toHaveLength(3);
  });

  test('refuses to archive or overwrite unrelated receipt files and symlinks', async () => {
    for (const linked of [false, true]) {
      const { root, artifacts, output } = await fixture();
      await mkdir(output);
      const receiptPath = join(output, 'release-record.json');
      const original = 'unrelated user evidence';
      const outside = join(root, 'outside.json');
      if (linked) {
        await writeFile(outside, original);
        await symlink(outside, receiptPath);
      } else {
        await writeFile(receiptPath, JSON.stringify({ schemaVersion: 1, status: 'not-our-receipt' }));
      }
      const before = await readFile(receiptPath, 'utf8');
      let called = false;
      await expect(withReleaseAttempt({ version, platform: 'mac', arch: 'arm64', releaseDir: artifacts, outputDir: output }, async () => { called = true; })).rejects.toThrow('unrelated');
      expect(called).toBe(false);
      expect(await readFile(receiptPath, 'utf8')).toBe(before);
      if (linked) expect(await readFile(outside, 'utf8')).toBe(original);
    }
  });

  test('detects same-name/same-size replacement', async () => {
    const { artifacts } = await fixture();
    const before = await inspectArtifacts(artifacts, version);
    const path = join(artifacts, `${prefix}.zip`);
    const original = await readFile(path);
    await writeFile(path, Buffer.alloc(original.length, 120));
    const after = await inspectArtifacts(artifacts, version);
    expect(before.find(file => file.name.endsWith('.zip'))?.size).toBe(after.find(file => file.name.endsWith('.zip'))?.size);
    expect(() => assertUnchanged(before, after)).toThrow('same-name');
  });

  test('uses real generator, exact hashes/URLs, bilingual notes and only Mac upload files', async () => {
    const { files, feed, text } = await generated();
    expect(feed.feedFiles.length).toBe(1);
    const parsed = validateManifest(text, version, files, text => yaml.load(text));
    expect(parsed?.preferredDownloadUrl).toBe(buildCnbDownloadBaseUrl('dlowapi/waven', 'v0.6.0') + `${prefix}.dmg`);
    expect(feed.uploadAssets.length).toBe(4);
    expect(feed.uploadAssets.some(path => path.endsWith('SHA256SUMS.txt'))).toBe(false);
    expect((await digestFile(feed.checksumFile)).size).toBeGreaterThan(0);
    const checksumRows = (await readFile(feed.checksumFile, 'utf8')).trim().split('\n');
    for (const file of files.filter(file => /\.(zip|dmg)$/.test(file.name))) expect(checksumRows).toContain(`${file.sha256}  ${file.name}`);
    expect(parsed?.notes).toContain('本版未经 Apple 公证');
    expect(parsed?.notes).toContain('not notarized by Apple');
  });

  test('rejects wrong YAML version, directory, SHA-512, size, compatibility path and notes', async () => {
    const { text, files } = await generated();
    const original = yaml.load(text);
    const mutations = [
      (m: any) => { m.version = '0.6.1'; },
      (m: any) => { m.files[0].url = m.files[0].url.replace('/v0.6.0/', '/v0.5.1/'); },
      (m: any) => { m.files[0].sha512 = 'corrupted'; },
      (m: any) => { m.files[0].size += 1; },
      (m: any) => { m.path = m.files[1].url; },
      (m: any) => { m.sha512 = 'corrupted'; },
      (m: any) => { m.files.push(m.files[0]); },
      (m: any) => { m.releaseNotes = ''; },
    ];
    for (const mutate of mutations) {
      const m = structuredClone(original);
      mutate(m);
      expect(() => validateManifest(yaml.dump(m), version, files, text => yaml.load(text))).toThrow();
    }
  });
});
