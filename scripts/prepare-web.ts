import { cp, mkdir, copyFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
const root = resolve(import.meta.dir, '..');
const target = resolve(root, 'apps/desktop/src-tauri/resources/web');
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
await cp(resolve(root, 'apps/desktop/dist'), target, { recursive: true });
await mkdir(resolve(root, 'apps/desktop/src-tauri/resources/licenses'), { recursive: true });
await copyFile(
  resolve(root, 'vendor/pi-web/LICENSE'),
  resolve(root, 'apps/desktop/src-tauri/resources/licenses/Pi-Web-LICENSE.txt'),
);
await copyFile(
  resolve(root, 'apps/desktop/public/icons/catppuccin/LICENSE'),
  resolve(root, 'apps/desktop/src-tauri/resources/licenses/Catppuccin-Icons-LICENSE.txt'),
);
console.log('Prepared the Pi Web client and attribution inside the application package.');
