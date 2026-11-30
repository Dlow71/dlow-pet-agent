import { accessSync, constants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Pi's search backend, resolved from app resources. Never downloads at user runtime. */
export async function ensureTool(name: string): Promise<string> {
  if (name !== 'rg' && name !== 'fd') throw new Error('Unknown bundled code tool');
  const resources = process.env.DLOW_PET_RESOURCE_DIR ?? dirname(fileURLToPath(import.meta.url));
  const path = resolve(
    resources,
    'code-tools',
    `${name}${process.platform === 'win32' ? '.exe' : ''}`,
  );
  accessSync(path, constants.X_OK);
  return path;
}
