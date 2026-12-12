import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
const temp = await mkdtemp(join(tmpdir(), 'waven-browser-test-'));
try {
  const output = join(temp, 'test.mjs');
  await build({
    entryPoints: ['tests-electron/agent-browser.ts'],
    outfile: output,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    external: ['electron'],
  });
  const electron = resolve('apps/desktop/node_modules/electron');
  const executable = join(
    electron,
    'dist',
    (await Bun.file(join(electron, 'path.txt')).text()).trim(),
  );
  const report = join(temp, 'status');
  const child = Bun.spawn([executable, '--user-data-dir=' + join(temp, 'profile'), output], {
    stdout: 'inherit',
    stderr: 'inherit',
    env: { ...process.env, WAVEN_TEST_REPORT: report },
  });
  const timeout = setTimeout(() => child.kill(), 60000);
  process.exitCode = await child.exited;
  clearTimeout(timeout);
  const status = await Bun.file(report).text();
  console.log(status);
  if (!status.startsWith('PASS ')) process.exitCode = 1;
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 5 });
}
