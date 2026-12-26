import { buildPaths, packageStorage } from './build-storage';
import { spawn, execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { mkdir, mkdtemp, cp, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
const root = resolve(import.meta.dir, '..'),
  desktop = join(root, 'apps/desktop');
const args = process.argv.slice(2),
  mode = args[0] ?? 'dev';
function run(
  command: string,
  parameters: string[],
  cwd = root,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, parameters, { cwd, env, stdio: 'inherit', windowsHide: true });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)),
    );
  });
}
function parseOption(flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}
function normalizeBuildFeedUrl(raw?: string): string | null {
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
if (!['dev', 'build'].includes(mode)) throw new Error('Use desktop dev or desktop build');
const isRelease = args.includes('--release');
const lite = args.includes('--lite');
if (lite && (isRelease || mode !== 'build')) throw Error('Use desktop:preview --lite for this experimental package');
process.env.WAVEN_LITE = lite ? '1' : '0';
const isUnsigned = args.includes('--unsigned');
const updateFeedUrl = normalizeBuildFeedUrl(
  parseOption('--feed-url') ?? process.env.DLOW_UPDATE_FEED_URL,
);
if (updateFeedUrl) process.env.DLOW_UPDATE_FEED_URL = updateFeedUrl;
const storage = mode === 'build' ? packageStorage(root) : undefined;
const outputDir = resolve(
  parseOption('--output-dir') ??
    storage?.output(isRelease, lite) ??
    join(desktop, lite ? 'release-lite' : 'release'),
);
if (isRelease) {
  if (!isUnsigned) {
    if (!process.env.CSC_LINK || !process.env.CSC_KEY_PASSWORD)
      throw new Error(
        'A signed Electron release requires CSC_LINK and CSC_KEY_PASSWORD. Use --release --unsigned for an unsigned release build, or --unsigned --preview for local acceptance.',
      );
    if (process.platform === 'darwin' && !process.env.APPLE_TEAM_ID)
      throw new Error('A macOS release requires notarization credentials');
  }
  process.env.DLOW_ELECTRON_RELEASE = '1';
  process.env.DLOW_ELECTRON_SIGNED = isUnsigned ? '0' : '1';
} else {
  process.env.DLOW_ELECTRON_RELEASE = '0';
  process.env.DLOW_ELECTRON_SIGNED = '0';
}
const electronPackage = join(desktop, 'node_modules/electron');
if (!existsSync(join(electronPackage, 'path.txt')))
  await run('node', [join(electronPackage, 'install.js')]);
async function compileHost(flags: string[] = []) {
  await run(process.execPath, ['scripts/build-runtime.ts', ...flags]);
  await run(process.execPath, ['scripts/build-electron.ts', ...flags]);
}
if (mode === 'dev') {
  await compileHost();
  const vite = spawn(process.execPath, ['run', '--cwd', desktop, 'dev'], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  });
  const stop = () => {
    vite.kill();
  };
  process.on('exit', stop);
  process.on('SIGINT', () => {
    stop();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    stop();
    process.exit(143);
  });
  try {
    const deadline = Date.now() + 20000;
    for (;;) {
      try {
        if ((await fetch('http://127.0.0.1:1420')).ok) break;
      } catch {}
      if (Date.now() > deadline) throw new Error('Vite startup timed out');
      await Bun.sleep(200);
    }
    const executable = execFileSync('node', ['-p', `require(${JSON.stringify(electronPackage)})`], {
      encoding: 'utf8',
    }).trim();
    const env: NodeJS.ProcessEnv = { ...process.env, DLOW_ELECTRON_DEV: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    await run(executable, [desktop], desktop, env);
  } finally {
    stop();
  }
} else {
  // Build from a fresh dependency tree; a previous package must never leak removed
  // modules or stale UI files into the next installer.
  const stagingRoot = resolve(
    parseOption('--staging-dir') ?? storage?.staging ?? join(root, '.local/electron-staging'),
  );
  await mkdir(stagingRoot, { recursive: true });
  const work = await mkdtemp(join(stagingRoot, 'app-'));
  try {
    // With a build disk, compile into this one job's tree on that disk. Don't
    // overwrite a running dev host or copy a second frontend from the checkout.
    const isolated = !!(storage || parseOption('--staging-dir'));
    const flags = isolated ? ['--package-stage', work] : [];
    const { app, resources } = buildPaths(root, flags);
    const staging = isolated ? app : work;
    await compileHost(flags);
    await run(process.execPath, [
      'run', '--cwd', desktop, 'build',
      ...(isolated ? ['--outDir', join(staging, 'dist')] : []),
    ]);
    const source = JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8'));
    const dependencies = Object.fromEntries(
      ['@napi-rs/keyring', 'electron-updater', 'koffi']
        .filter((name) => source.dependencies[name])
        .map((name) => [name, source.dependencies[name]]),
    );
    await writeFile(
      join(staging, 'package.json'),
      JSON.stringify(
        {
          name: 'dlowapi-desktop',
          version: source.version,
          productName: 'Waven',
          description: 'Waven AI 工作台',
          author: 'DLOWAPI',
          private: true,
          type: 'module',
          main: 'electron-dist/main.mjs',
          dependencies,
        },
        null,
        2,
      ),
    );
    if (!isolated) {
      await cp(join(desktop, 'electron-dist'), join(staging, 'electron-dist'), { recursive: true });
      await cp(join(desktop, 'dist'), join(staging, 'dist'), { recursive: true });
    }
    await run(
      process.execPath,
      ['install', '--production', '--linker=hoisted', '--ignore-scripts'],
      staging,
    );
    const preview = process.env.DLOW_ELECTRON_RELEASE !== '1';
    const signed = !preview && process.env.DLOW_ELECTRON_SIGNED === '1';
    const publish =
      !preview && updateFeedUrl
        ? [
            {
              provider: 'generic',
              url: updateFeedUrl,
              channel: 'electron',
            },
          ]
        : null;
    const configuration = {
      appId: preview ? 'com.dlow.pet-agent.electron-preview' : 'com.dlow.pet-agent',
      productName: preview ? 'Waven Preview' : 'Waven',
      electronVersion: source.devDependencies.electron,
      electronDist: resolve(electronPackage, 'dist'),
      directories: { app: staging, output: outputDir },
      asar: true,
      npmRebuild: false,
      files: [
        'electron-dist/**',
        'dist/**',
        'package.json',
        'node_modules/**',
        '!**/*.pdb',
        '!**/test/**',
        '!**/tests/**',
        '!electron-dist/tests/**',
        '!**/node-addon-api/**',
        `!**/prebuilds/${process.platform === 'win32' ? 'darwin-*' : 'win32-*'}/**`,
      ],
      extraResources: [
        {
          from: resources,
          to: 'runtime',
          filter: ['**/*', '!web/**', '!node_modules{,/**/*}', ...(lite ? ['!browser-runtime{,/**/*}', '!browser-runtime.json'] : [])],
        },
        // Keep the entire hoisted tree, including worker/WASM transitive assets.
        {
          from: join(resources, 'node_modules'),
          to: 'runtime/node_modules',
          filter: ['**/*', '!**/*.pdb'],
        },
      ],
      artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
      publish,
      win: {
        target: ['nsis'],
        icon: join(root, 'assets/branding/app-icon.ico'),
        signAndEditExecutable: true,
        signExecutable: signed,
        verifyUpdateCodeSignature: signed,
      },
      nsis: {
        include: join(root, 'installers/windows/update.nsh'),
        oneClick: false,
        perMachine: false,
        allowToChangeInstallationDirectory: true,
        deleteAppDataOnUninstall: false,
        createDesktopShortcut: true,
      },
      mac: {
        target: ['dmg', 'zip'],
        // Fuses modify Electron's signed executable. Unsigned builds still need
        // a valid ad-hoc signature for macOS bundle validation and Finder launch.
        ...(!signed ? { identity: '-' } : {}),
        icon: join(root, 'assets/branding/app-icon.icns'),
        category: 'public.app-category.productivity',
        hardenedRuntime: true,
        entitlements: join(desktop, 'electron/entitlements.mac.plist'),
        entitlementsInherit: join(desktop, 'electron/entitlements.mac.plist'),
        minimumSystemVersion: '13.0',
      },
      dmg: { sign: signed },
      electronFuses: {
        runAsNode: false,
        enableNodeOptionsEnvironmentVariable: false,
        enableNodeCliInspectArguments: false,
        enableEmbeddedAsarIntegrityValidation: true,
        onlyLoadAppFromAsar: true,
      },
    };
    const configFile = join(isolated ? work : join(root, '.local'), 'electron-builder.json');
    await writeFile(configFile, JSON.stringify(configuration, null, 2));
    const builder = join(desktop, 'node_modules/electron-builder/cli.js');
    const env = { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: signed ? 'true' : 'false' };
    const targets = args.includes('--dir')
      ? ['--dir']
      : process.platform === 'win32'
        ? ['--win', 'nsis', '--x64']
        : process.platform === 'darwin'
          ? ['--mac', 'dmg', 'zip']
          : ['--linux', 'AppImage'];
    await run(
      'node',
      [builder, '--config', configFile, '--publish', 'never', ...targets],
      root,
      env,
    );
    const packagedResources =
      process.platform === 'darwin'
        ? join(
            outputDir,
            `mac${process.arch === 'arm64' ? '-arm64' : ''}`,
            `${configuration.productName}.app/Contents/Resources`,
          )
        : join(outputDir, 'win-unpacked/resources');
    if (existsSync(join(packagedResources, 'runtime/browser-runtime')) === lite)
      throw new Error('Packaged browser does not match build variant');
    for (const name of [
      'node-pty', 'playwright-core', '@earendil-works/pi-coding-agent',
      '@earendil-works/pi-agent-core', '@earendil-works/pi-ai', '@earendil-works/pi-tui',
      'jiti', 'typebox',
    ]) {
      if (!existsSync(join(packagedResources, 'runtime/node_modules', name, 'package.json')))
        throw new Error(`Standalone runtime dependency missing from package: ${name}`);
    }
    if (process.platform === 'darwin')
      await run('codesign', [
        '--verify',
        '--deep',
        '--strict',
        resolve(packagedResources, '../..'),
      ]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
