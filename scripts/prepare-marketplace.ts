import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { createPackageArchive } from '../apps/desktop/electron/package-archive';
import { buildPaths } from './build-storage';
const root = resolve(import.meta.dir, '..'), output = join(buildPaths(root).resources, 'marketplace');
mkdirSync(join(output, 'packages'), { recursive: true });
const index = JSON.parse(readFileSync(join(root, 'assets/marketplace/curated.json'), 'utf8'));
for (const item of index.packages) {
  if (item.source?.startsWith('npm:')) continue;
  const directory = join(root, 'packages/builtin-packages', item.name), files = new Map<string, Buffer>();
  const visit = (dir: string) => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const path = join(dir, entry.name); if (entry.isDirectory()) visit(path); else files.set(relative(directory, path).split('\\').join('/'), readFileSync(path)); } }; visit(directory);
  const manifest = JSON.parse(files.get('package.json')!.toString()), bytes = createPackageArchive(files);
  Object.assign(item, { version: manifest.version, description: manifest.description, tarball: `packages/${item.name}-${manifest.version}.tgz`, sha256: createHash('sha256').update(bytes).digest('hex'), source: `curated:${item.name}` });
  writeFileSync(join(output, item.tarball), bytes);
}
writeFileSync(join(output, 'curated.json'), JSON.stringify(index, null, 2));
console.log(`Bundled ${index.packages.filter((p: any) => p.source.startsWith('curated:')).length} checksum-verified offline Pi packages.`);
