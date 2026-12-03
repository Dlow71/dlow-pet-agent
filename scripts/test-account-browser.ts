import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { resolve, join } from 'node:path';

const root = resolve(import.meta.dir, '..');
const gateway = resolve(process.argv[2] ?? join(root, '../dlow-newapi'));
const output = join(root, 'apps/desktop/electron-dist/tests/browser-account-e2e.mjs');
await build({
  entryPoints: [join(root, 'tests/fixtures/browser-account-e2e.ts')],
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['playwright-core', '@napi-rs/keyring'],
  banner: { js: "import {createRequire} from 'node:module'; const require = createRequire(import.meta.url);" },
});
const child = spawn('go', ['test', '-p', '2', './controller', '-run', 'TestDesktop|TestOpenWebUI', '-count=1'], {
  cwd: gateway,
  env: { ...process.env, DLOW_DESKTOP_E2E_SCRIPT: output,
    DLOW_DESKTOP_NODE_PATH: join(root, 'apps/desktop/resources', process.platform === 'win32' ? 'node.exe' : 'node') },
  stdio: 'inherit', windowsHide: true,
});
process.exitCode = await new Promise<number>((resolve, reject) => {
  child.once('error', reject);
  child.once('exit', code => resolve(code ?? 1));
});
