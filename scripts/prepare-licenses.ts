import { buildPaths } from './build-storage';
import { readdir, readFile, writeFile, mkdir, copyFile, cp } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const root = resolve(import.meta.dir, '..');
const { resources } = buildPaths(root);
const destination = resolve(resources, 'licenses/npm');
await mkdir(destination, { recursive: true });
const seen = new Set<string>();
const inventory: Record<string, unknown>[] = [];
async function collectModules(modules: string, runtime = false): Promise<void> {
  let names: string[];
  try {
    names = await readdir(modules);
  } catch {
    return;
  }
  const directories: string[] = [];
  for (const name of names) {
    if (name.startsWith('@')) {
      for (const child of await readdir(join(modules, name)))
        directories.push(join(modules, name, child));
    } else directories.push(join(modules, name));
  }
  for (const directory of directories) {
    let metadata: any;
    try {
      metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    } catch {
      continue;
    }
    const id = `${metadata.name}@${metadata.version}`;
    // Inspect nested versions even if this parent package has already been seen.
    if (runtime) await collectModules(join(directory, 'node_modules'), true);
    if (seen.has(id)) continue;
    seen.add(id);
    const files: string[] = [];
    const folder = id.replace(/[^a-zA-Z0-9._+-]/g, '_');
    const candidates = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const candidate of candidates) {
      if (!/(licen[sc]e|notice|copyright|ofl)/i.test(candidate.name))
        continue;
      await mkdir(join(destination, folder), { recursive: true });
      await cp(join(directory, candidate.name), join(destination, folder, candidate.name), { recursive: true });
      files.push(`${folder}/${candidate.name}`);
    }
    // Pi's published workspace packages omit the monorepo MIT LICENSE file.
    if (metadata.name.startsWith('@earendil-works/pi-') && metadata.license === 'MIT') {
      await mkdir(join(destination, folder), { recursive: true });
      await copyFile(resolve(root, 'assets/licenses/Pi-LICENSE.txt'), join(destination, folder, 'Pi-LICENSE.txt'));
      files.push(`${folder}/Pi-LICENSE.txt`);
    }
    inventory.push({
      name: metadata.name,
      version: metadata.version,
      license: metadata.license ?? 'See upstream package',
      files,
      runtime,
    });
  }
}
// Collect actual shipped modules first, even if absent from the workspace Bun cache.
await collectModules(resolve(resources, 'node_modules'), true);
for (const item of await readdir(resolve(root, 'node_modules/.bun'), { withFileTypes: true })) {
  if (!item.isDirectory() || item.name === 'node_modules') continue;
  await collectModules(resolve(root, 'node_modules/.bun', item.name, 'node_modules'));
}
await cp(resolve(root, 'apps/desktop/node_modules/unpdf/dist/licenses'), join(destination, 'unpdf-pdfjs'), { recursive: true });
inventory.sort((a, b) => String(a.name).localeCompare(String(b.name)));
await writeFile(join(destination, 'INDEX.json'), JSON.stringify(inventory, null, 2));
console.log(`Preserved dependency license inventory (${inventory.length} build/runtime packages).`);
