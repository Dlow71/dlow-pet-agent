import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

test('bundled Node and Chromium operate a real form and enforce denied writes, stale refs and cleanup', async () => {
  const result = await new Promise<{ code: number | null; output: string }>(
    (resolveResult, reject) => {
      const child = spawn(
        resolve('apps/desktop/src-tauri/resources/node'),
        ['--experimental-transform-types', resolve(import.meta.dir, 'browser-check.ts')],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { DLOW_PET_RESOURCE_DIR: resolve('apps/desktop/src-tauri/resources') },
        },
      );
      let output = '';
      child.stdout.on('data', (data) => (output += data));
      child.stderr.on('data', (data) => (output += data));
      child.once('error', reject);
      child.once('exit', (code) => resolveResult({ code, output }));
    },
  );
  expect(result.code, result.output).toBe(0);
  expect(result.output).toContain('"passed":true');
}, 30000);
