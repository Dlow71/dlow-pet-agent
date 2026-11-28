import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

test('built Pi Web renders SDK tool-call transcripts and keeps its composer inside the host API boundary', async () => {
  const result = await new Promise<{ code: number | null; output: string }>(
    (resolveResult, reject) => {
      let output = '';
      const child = spawn(
        resolve(
          'apps/desktop/src-tauri/resources',
          process.platform === 'win32' ? 'node.exe' : 'node',
        ),
        [
          '--experimental-transform-types',
          '--disable-warning=ExperimentalWarning',
          resolve('tests/workbench-ui-check.ts'),
        ],
        { stdio: 'pipe' },
      );
      child.stdout.on('data', (data) => (output += data));
      child.stderr.on('data', (data) => (output += data));
      child.once('error', reject);
      child.once('exit', (code) => resolveResult({ code, output }));
    },
  );
  expect(result.code, result.output).toBe(0);
}, 30000);
