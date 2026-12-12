import { buildOnline } from './build-online-setup';
import { resolve, join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
if (!process.argv[2]) throw Error('Supply the local Waven DMG to test');
const input = resolve(process.argv[2]);
const demo = process.argv.includes('--demo');
const dir = await mkdtemp(join(tmpdir(), 'waven-installer-test-'));
let mode = 'real';
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch() {
    if (mode === 'damaged') return new Response(new Uint8Array(Bun.file(input).size));
    if (mode === 'short') return new Response('truncated');
    return new Response(Bun.file(input));
  },
});
try {
  const app = await buildOnline(input, server.url.href, dir, true);
  const executable = join(app, 'Contents/MacOS/WavenSetup');
  console.log('Bootstrap executable bytes', Bun.file(executable).size);
  const archive = join(dir, 'Waven-Setup.zip');
  const zip = Bun.spawn(['ditto', '-c', '-k', '--keepParent', app, archive], { stderr: 'inherit' });
  if (await zip.exited) throw Error('Could not archive the installer');
  console.log('Bootstrap ZIP bytes including app icon', Bun.file(archive).size);
  if (demo) {
    const child = Bun.spawn([executable], { stdout: 'inherit', stderr: 'inherit' });
    process.exitCode = await child.exited;
  } else
    for (mode of ['real', 'damaged', 'short']) {
      const child = Bun.spawn([executable, '--verify-only'], {
        stdout: 'inherit',
        stderr: 'inherit',
      });
      const code = await child.exited;
      if (code !== (mode === 'real' ? 0 : 1)) throw Error(mode + ' payload returned ' + code);
      console.log(mode, 'passed');
    }
} finally {
  server.stop(true);
  await rm(dir, { recursive: true, force: true });
}
