import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    asset: { type: 'string' },
    version: { type: 'string' },
    tag: { type: 'string' },
    repository: { type: 'string', default: 'Dlow71/dlow-pet-agent' },
    output: { type: 'string', default: '.local/release/latest.json' },
    'notes-file': { type: 'string' },
  },
  strict: true,
});
if (!values.asset || !values.version || !values.tag)
  throw new Error('Required: --asset <macOS .app.tar.gz> --version <SemVer> --tag <GitHub tag>');
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(values.version))
  throw new Error('Invalid release version');
if (!/^[\w.-]+\/[\w.-]+$/.test(values.repository!)) throw new Error('Invalid repository');
if (!values.asset.endsWith('.app.tar.gz')) throw new Error('A macOS updater archive is required');
const signature = (await readFile(`${values.asset}.sig`, 'utf8')).trim();
if (!signature || !/^[A-Za-z0-9+/=]+$/.test(signature))
  throw new Error('Missing or malformed updater signature');
const asset = basename(values.asset);
const notes = values['notes-file'] ? await readFile(values['notes-file'], 'utf8') : '';
const manifest = {
  version: values.version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'darwin-aarch64': {
      signature,
      url: `https://github.com/${values.repository}/releases/download/${encodeURIComponent(values.tag)}/${encodeURIComponent(asset)}`,
    },
  },
};
const output = resolve(values.output!);
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(manifest, null, 2) + '\n');
console.log(`Prepared macOS arm64 update manifest for ${values.version}.`);
