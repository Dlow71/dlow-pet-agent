import { buildPaths } from './build-storage';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const { resources, dependencies: stagingRoot } = buildPaths(root);
const output = join(resources, 'node_modules');
const adapter = await Bun.file(join(root, 'packages/agent-adapter/package.json')).json();
const capabilities = await Bun.file(join(root, 'packages/capabilities/package.json')).json();
const pi = JSON.parse(await readFile(
  join(root, 'packages/agent-adapter/node_modules/@earendil-works/pi-coding-agent/package.json'), 'utf8',
));

// Keep every external entry pinned to the same SDK/browser versions as the app.
const dependencies: Record<string, string> = {
  ...Object.fromEntries(
    ['@earendil-works/pi-coding-agent', '@earendil-works/pi-agent-core', '@earendil-works/pi-ai']
      .map((name) => [name, adapter.dependencies[name]]),
  ),
  '@earendil-works/pi-tui': pi.dependencies['@earendil-works/pi-tui'],
  typebox: pi.dependencies.typebox,
  jiti: pi.dependencies.jiti,
  'playwright-core': capabilities.dependencies['playwright-core'],
};
if (pi.version !== '1.6.1' || Object.entries(dependencies).some(([name, version]) =>
  !/^\d+\.\d+\.\d+$/.test(version) || (name.startsWith('@earendil-works/pi-') && version !== pi.version),
)) throw new Error('Standalone runtime dependencies must match the pinned Pi 1.6.1 toolchain.');

await mkdir(stagingRoot, { recursive: true });
const staging = await mkdtemp(join(stagingRoot, 'production-'));
try {
  await writeFile(join(staging, 'package.json'), JSON.stringify({
    name: 'dlow-standalone-runtime', private: true, type: 'module', dependencies,
  }, null, 2));
  const install = spawnSync(process.execPath,
    ['install', '--production', '--linker=hoisted', '--ignore-scripts'],
    { cwd: staging, stdio: 'inherit', windowsHide: true },
  );
  if (install.error) throw install.error;
  if (install.status !== 0) throw new Error(`Runtime dependency installation exited with ${install.status}`);
  const modules = join(staging, 'node_modules');
  // build-electron also writes here; preserve its native PTY on repeated builds.
  if (existsSync(join(output, 'node-pty')))
    await cp(join(output, 'node-pty'), join(modules, 'node-pty'), { recursive: true });
  async function prune(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isFile() && /\.(pdb|map)$/i.test(entry.name)) {
        await rm(path);
      } else if (entry.isDirectory()) {
        if (/^(darwin|linux|win32|android|freebsd|openbsd)-(x64|arm64|arm|ia32)(-|$)/.test(entry.name)
          && !entry.name.startsWith(`${process.platform}-${process.arch}`))
          await rm(path, { recursive: true });
        else await prune(path);
      }
    }
  }
  await prune(modules);
  const previous = join(staging, 'previous-node_modules');
  const hadPrevious = existsSync(output);
  if (hadPrevious) await rename(output, previous);
  try {
    await rename(modules, output);
  } catch (error) {
    if (hadPrevious) await rename(previous, output);
    throw error;
  }
  console.log(`Prepared standalone production dependencies (Pi ${pi.version}, Playwright ${dependencies['playwright-core']}).`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
