import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

test('desktop provider management and adaptive reasoning slider preserve host settings and keyboard access', async () => {
  const result = await new Promise<{ code: number | null; output: string }>((done, reject) => {
    const child = spawn(
      resolve(
        'apps/desktop/src-tauri/resources',
        process.platform === 'win32' ? 'node.exe' : 'node',
      ),
      [
        '--experimental-transform-types',
        '--disable-warning=ExperimentalWarning',
        resolve('tests/model-management-ui-check.ts'),
      ],
      { stdio: 'pipe', timeout: 45000 },
    );
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.stderr.on('data', (data) => (output += data));
    child.once('error', reject);
    child.once('close', (code) => done({ code, output }));
  });
  expect(result.code, result.output).toBe(0);
  expect(result.output).toContain('"passed":true');
}, 55000);
