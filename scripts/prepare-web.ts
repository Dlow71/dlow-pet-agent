import { mkdir, copyFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
const root = resolve(import.meta.dir, '..');
const target = resolve(root, 'apps/desktop/src-tauri/resources/web');
await rm(target, { recursive: true, force: true });
await mkdir(resolve(root, 'apps/desktop/src-tauri/resources/licenses'), { recursive: true });
await copyFile(
  resolve(root, 'vendor/pi-web/LICENSE'),
  resolve(root, 'apps/desktop/src-tauri/resources/licenses/Pi-Web-LICENSE.txt'),
);
await copyFile(
  resolve(root, 'apps/desktop/public/icons/catppuccin/LICENSE'),
  resolve(root, 'apps/desktop/src-tauri/resources/licenses/Catppuccin-Icons-LICENSE.txt'),
);
let dependency = createRequire(resolve(root, 'apps/desktop/package.json'));
for (const name of ['react-dom', 'dom', 'core', 'utils']) {
  const manifest = dependency.resolve(`@floating-ui/${name}/package.json`);
  await copyFile(
    resolve(dirname(manifest), 'LICENSE'),
    resolve(root, `apps/desktop/src-tauri/resources/licenses/Floating-UI-${name}-LICENSE.txt`),
  );
  dependency = createRequire(manifest);
}
console.log('Prepared desktop UI attribution; retired duplicate Pi Web resources are excluded.');
