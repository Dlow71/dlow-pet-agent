import { browserCache } from './build-storage';
import { createRequire } from 'node:module';
import { existsSync, constants } from 'node:fs';
import { cp, mkdir, writeFile, readdir, readlink, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, dirname, relative, join, isAbsolute, sep } from 'node:path';

const root = resolve(import.meta.dir, '..');
const require = createRequire(resolve(root, 'packages/capabilities/package.json'));
const packageFile = require.resolve('playwright-core/package.json');
const packageRoot = dirname(packageFile);
const cache = browserCache(root);
const output = resolve(root, 'apps/desktop/resources');
const environment = {
  ...process.env,
  PLAYWRIGHT_BROWSERS_PATH: cache,
  PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT: '120000',
};
const locate = () =>
  execFileSync(
    'node',
    ['-e', `console.log(require(${JSON.stringify(packageRoot)}).chromium.executablePath())`],
    { env: environment, encoding: 'utf8' },
  ).trim();
let executable = locate();
// A complete pinned runtime in the checkout is sufficient for development
// when a separate build cache is unplugged or was cleaned after packaging.
const bundled = resolve(output, 'browser-runtime', relative(cache, executable));
if (!existsSync(executable) && !existsSync(bundled)) {
  await mkdir(cache, { recursive: true });
  console.log('Preparing the pinned Chromium runtime for the self-contained application…');
  execFileSync('node', [join(packageRoot, 'cli.js'), 'install', '--no-shell', 'chromium'], {
    env: environment,
    stdio: 'inherit',
  });
  executable = locate();
}
if (!existsSync(executable) && !existsSync(bundled))
  throw new Error(
    'The pinned Chromium runtime is missing; a complete application cannot be built.',
  );
const path = relative(cache, executable);
if (path.startsWith('..')) throw new Error('Chromium executable escaped its private build cache');
const directory = path.split(/[\\/]/)[0];
const target = resolve(output, 'browser-runtime', directory);
async function externalLinks(directory: string, root = directory): Promise<boolean> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const link = await readlink(path);
      if (isAbsolute(link) || !resolve(directory, link).startsWith(resolve(root) + sep))
        return true;
    } else if (entry.isDirectory() && (await externalLinks(path, root))) return true;
  }
  return false;
}
if (existsSync(target) && (await externalLinks(target)))
  await rm(target, { recursive: true, force: true });
if (!existsSync(resolve(output, 'browser-runtime', path))) {
  await mkdir(dirname(target), { recursive: true });
  await cp(resolve(cache, directory), target, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
  });
}
const dependencies = resolve(output, 'node_modules/playwright-core');
await mkdir(dirname(dependencies), { recursive: true });
await cp(packageRoot, dependencies, {
  recursive: true,
  mode: constants.COPYFILE_FICLONE,
  verbatimSymlinks: true,
});
if (await externalLinks(target))
  throw new Error('Bundled browser links must stay inside the packaged runtime.');
await writeFile(
  resolve(output, 'browser-runtime.json'),
  JSON.stringify(
    {
      packageVersion: require('playwright-core/package.json').version,
      platform: process.platform,
      arch: process.arch,
      executable: path,
    },
    null,
    2,
  ),
);
console.log(
  `Prepared bundled Chromium (${process.platform}/${process.arch}); no user-installed browser is required.`,
);
