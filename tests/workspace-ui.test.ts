import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

test('Pi workspace UI groups conversations, renders desktop Markdown, edits files and connects model selection and autocomplete', async () => {
  const result = await new Promise<{ code: number | null; output: string }>((done, reject) => {
    const child = spawn(
      resolve('apps/desktop/src-tauri/resources', process.platform === 'win32' ? 'node.exe' : 'node'),
      [
        '--experimental-transform-types',
        '--disable-warning=ExperimentalWarning',
        resolve('tests/workspace-ui-check.ts'),
      ],
      // The complete desktop/mobile flow normally takes 25–35 seconds. Keep
      // its total budget separate from the check's 8-second action timeout,
      // and terminate first so a failure reports captured output to Bun.
      { stdio: 'pipe', timeout: 80000 },
    );
    let output = '';
    child.stdout.on('data', (data) => {
      output += data;
    });
    child.stderr.on('data', (data) => {
      output += data;
    });
    child.once('error', reject);
    child.once('close', (code, signal) => done({
      code,
      output: signal ? `${output}\nUI check terminated with ${signal}` : output,
    }));
  });
  expect(result.code, result.output).toBe(0);
  expect(result.output).toContain('"passed":true');
}, 90000);
