import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

for (const script of ['browser-check.ts', 'browser-flow-check.ts'])
  test(
    script +
      ' bundled Node and Chromium operate a real form and enforce denied writes, stale refs and cleanup',
    async () => {
      const result = await new Promise<{ code: number | null; output: string }>(
        (resolveResult, reject) => {
          const child = spawn(
            resolve('apps/desktop/resources', process.platform === 'win32' ? 'node.exe' : 'node'),
            ['--experimental-transform-types', resolve(import.meta.dir, script)],
            {
              stdio: ['ignore', 'pipe', 'pipe'],
              env: { DLOW_PET_RESOURCE_DIR: resolve('apps/desktop/resources') },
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
      expect(result.output).toContain(
        script === 'browser-flow-check.ts' ? 'Browser flow passed' : '"passed":true',
      );
    },
    30000,
  );
