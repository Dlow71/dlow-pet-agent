import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

test('Pi workspace UI groups conversations, renders desktop Markdown, edits files and connects model selection and autocomplete', async () => {
  const result = await new Promise<{ code: number | null; output: string }>((done, reject) => {
    const child = spawn(
      resolve('apps/desktop/src-tauri/resources/node'),
      [
        '--experimental-transform-types',
        '--disable-warning=ExperimentalWarning',
        resolve('tests/workspace-ui-check.ts'),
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
}, 45000);
