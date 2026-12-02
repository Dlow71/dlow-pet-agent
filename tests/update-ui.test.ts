import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

test('topbar update pill stays hidden while idle and supports click-to-download, progress, busy guard and bilingual manual download', async () => {
  const result = await new Promise<{ code: number | null; output: string }>((done, reject) => {
    const child = spawn(
      resolve('apps/desktop/resources/node'),
      [
        '--experimental-transform-types',
        '--disable-warning=ExperimentalWarning',
        resolve('tests/update-ui-check.ts'),
      ],
      { stdio: 'pipe' },
    );
    let output = '';
    child.stdout.on('data', (data) => {
      output += data;
    });
    child.stderr.on('data', (data) => {
      output += data;
    });
    child.once('error', reject);
    child.once('exit', (code) => done({ code, output }));
  });
  expect(result.code, result.output).toBe(0);
}, 90000);
