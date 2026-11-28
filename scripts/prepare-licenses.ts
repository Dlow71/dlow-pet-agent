import { readdir, readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const root = resolve(import.meta.dir, '..');
const destination = resolve(root, 'apps/desktop/src-tauri/resources/licenses/npm');
await mkdir(destination, { recursive: true });
const seen = new Set<string>();
const inventory: Record<string, unknown>[] = [];
for (const item of await readdir(resolve(root, 'node_modules/.bun'), { withFileTypes: true })) {
  if (!item.isDirectory() || item.name === 'node_modules') continue;
  const modules = resolve(root, 'node_modules/.bun', item.name, 'node_modules');
  let names: string[];
  try {
    names = await readdir(modules);
  } catch {
    continue;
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
    if (seen.has(id)) continue;
    seen.add(id);
    const files: string[] = [];
    const folder = id.replace(/[^a-zA-Z0-9._+-]/g, '_');
    const candidates = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const candidate of candidates) {
      if (!candidate.isFile() || !/(licen[sc]e|notice|copyright|ofl)/i.test(candidate.name))
        continue;
      await mkdir(join(destination, folder), { recursive: true });
      await copyFile(join(directory, candidate.name), join(destination, folder, candidate.name));
      files.push(`${folder}/${candidate.name}`);
    }
    inventory.push({
      name: metadata.name,
      version: metadata.version,
      license: metadata.license ?? 'See upstream package',
      files,
    });
  }
}
inventory.sort((a, b) => String(a.name).localeCompare(String(b.name)));
await writeFile(join(destination, 'INDEX.json'), JSON.stringify(inventory, null, 2));
console.log(`Preserved dependency license inventory (${inventory.length} build/runtime packages).`);
