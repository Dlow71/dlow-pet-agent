import { createHash } from 'node:crypto';
import { packageStorage } from './build-storage';
import { createReadStream } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

// The existing installer and update archives stay unchanged. Build this separate,
// version-specific launcher only after the final payload has been signed.
export async function releasePin(file: string, source: string, local = false) {
  const url = new URL(source);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(local
      ? url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port
      : url.protocol === 'https:')
  )
    throw Error('Supply a public HTTPS release directory without credentials, query or fragment');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  const name = basename(file);
  const match =
    /^Waven( Preview)?-(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?)-(mac-arm64\.dmg|mac-x64\.dmg|win-x64\.exe)$/.exec(
      name,
    );
  if (!match || (match[1] && !local))
    throw Error('Use a versioned Waven offline installer. Preview builds are local only.');
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > 2 ** 31) throw Error('Invalid release file');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return {
    version: match[2],
    platform: match[3].split('.')[0],
    bytes: stat.size,
    hash: hash.digest('hex'),
    url: new URL(encodeURIComponent(name), url).href,
  };
}

export async function buildOnline(file: string, base: string, dir: string, local = false) {
  const root = resolve(import.meta.dir, '..');
  const pin = await releasePin(file, base, local);
  await mkdir(dir, { recursive: true });
  const prefix = join(
    dir,
    'Waven-Setup-' + pin.version + '-' + pin.platform + (local ? '-local' : ''),
  );
  if (pin.platform === 'win-x64') {
    if (local) throw Error('Use go test for local HTTPS downloads');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GOOS: 'windows',
      GOARCH: 'amd64',
      CGO_ENABLED: '0',
    };
    // The active Go binary knows its own root, including on machines switching SDKs.
    delete env.GOROOT;
    // No shell. Exclude quotation marks and whitespace from go linker's -X syntax.
    if (!/^https:\/\/[a-zA-Z0-9%./_:~@+-]+$/.test(pin.url))
      throw Error('Unsupported download address');
    execFileSync(
      'go',
      [
        'build',
        '-trimpath',
        '-ldflags',
        '-H=windowsgui -s -w -X main.digest=' +
          pin.hash +
          ' -X main.length=' +
          pin.bytes +
          ' -X main.address=' +
          pin.url +
          ' -X main.version=' +
          pin.version,
        '-o',
        prefix + '.exe',
        '.',
      ],
      { env, cwd: join(root, 'installers/windows'), stdio: 'inherit' },
    );
    return prefix + '.exe';
  }
  if (process.platform !== 'darwin') throw Error('Build the macOS installer on macOS');
  const app = prefix + '.app',
    contents = join(app, 'Contents'),
    executable = join(contents, 'MacOS/WavenSetup');
  const temp = await mkdtemp(join(tmpdir(), 'waven-pin-'));
  try {
    await mkdir(app);
    await mkdir(join(contents, 'MacOS'), { recursive: true });
    await mkdir(join(contents, 'Resources'), { recursive: true });
    await cp(join(root, 'assets/branding/app-icon.icns'), join(contents, 'Resources/Waven.icns'));
    const config = join(temp, 'Release.swift');
    await writeFile(
      config,
      [
        'import Foundation',
        'let releaseVersion = ' + JSON.stringify(pin.version),
        'let releaseURL = URL(string: ' + JSON.stringify(pin.url) + ')!',
        'let releaseSize: Int64 = ' + pin.bytes,
        'let releaseHash = ' + JSON.stringify(pin.hash),
        'let loopbackTest = ' + local,
      ].join('\n'),
    );
    await writeFile(
      join(contents, 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Waven Setup</string>
<key>CFBundleExecutable</key><string>WavenSetup</string>
<key>CFBundleIdentifier</key><string>com.dlow.waven.setup</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>Waven.icns</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>${pin.version.split('-')[0]}</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>`,
    );
    execFileSync(
      'swiftc',
      [
        '-Osize',
        '-target',
        pin.platform === 'mac-arm64' ? 'arm64-apple-macos13' : 'x86_64-apple-macos13',
        join(root, 'installers/mac/main.swift'),
        config,
        '-o',
        executable,
      ],
      { stdio: 'inherit' },
    );
    execFileSync('codesign', ['--force', '--sign', '-', '--options', 'runtime', app], {
      stdio: 'inherit',
    });
    execFileSync('codesign', ['--verify', '--strict', app], { stdio: 'inherit' });
    return app;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  const [file, base, out] = process.argv.slice(2);
  if (!file || !base)
    throw Error(
      'Usage: bun run setup:build <offline-installer> <https-release-directory> [output-dir]',
    );
  const storage = out === undefined ? packageStorage(resolve(import.meta.dir, '..')) : undefined;
  console.log(
    'Local build only. Apply distribution signing before publishing.',
    await buildOnline(resolve(file), base, resolve(out ?? storage?.setup ?? '.local/setup')),
  );
}
