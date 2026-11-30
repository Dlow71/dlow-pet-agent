import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    asset: { type: 'string', multiple: true },
    platform: { type: 'string', multiple: true },
    version: { type: 'string' },
    tag: { type: 'string' },
    repository: { type: 'string', default: 'Dlow71/dlow-pet-agent' },
    output: { type: 'string', default: '.local/release/latest.json' },
    'notes-file': { type: 'string' },
  },
  strict: true,
});
if (!values.asset?.length || !values.version || !values.tag)
  throw new Error('Required: --asset <signed artifact> --platform <target> --version <SemVer> --tag <GitHub tag>');
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(values.version))
  throw new Error('Invalid release version');
if (!/^[\w.-]+\/[\w.-]+$/.test(values.repository!)) throw new Error('Invalid repository');
const targets = values.platform ?? (values.asset.length === 1 && values.asset[0].endsWith('.app.tar.gz') ? ['darwin-aarch64'] : []);
if (targets.length !== values.asset.length || new Set(targets).size !== targets.length)
  throw new Error('Each asset requires one unique --platform, in the same order');
const platforms: Record<string, { signature: string; url: string }> = {};
for (let index = 0; index < targets.length; index++) {
  const platform = targets[index];
  const path = values.asset[index];
  if (!/^(darwin-(aarch64|x86_64)|windows-(aarch64|x86_64))$/.test(platform))
    throw new Error('Unsupported updater platform');
  if (platform.startsWith('darwin-') ? !path.endsWith('.app.tar.gz') : !path.endsWith('.exe'))
    throw new Error('Updater artifact does not match its platform');
  const signature = (await readFile(`${path}.sig`, 'utf8')).trim();
  if (!signature || !/^[A-Za-z0-9+/=]+$/.test(signature)) throw new Error('Missing or malformed updater signature');
  platforms[platform] = {
    signature,
    url: `https://github.com/${values.repository}/releases/download/${encodeURIComponent(values.tag)}/${encodeURIComponent(basename(path))}`,
  };
}
const notes = values['notes-file'] ? await readFile(values['notes-file'], 'utf8') : '';
const manifest = {
  version: values.version,
  notes,
  pub_date: new Date().toISOString(),
  platforms,
};
const output = resolve(values.output!);
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(manifest, null, 2) + '\n');
console.log(`Prepared ${targets.join(', ')} update manifest for ${values.version}.`);
