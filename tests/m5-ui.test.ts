import { expect, test } from 'bun:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
test('M5 renderer: bilingual narrow Run Now, learned-skill review and mandatory plugin consent', async () => {
  const result = await promisify(execFile)(resolve('apps/desktop/resources', process.platform === 'win32' ? 'node.exe' : 'node'), ['--experimental-transform-types', '--disable-warning=ExperimentalWarning', resolve('tests/m5-ui-check.ts')], { timeout: 55000, windowsHide: true });
  expect(result.stdout).toContain('M5 UI passed');
}, 65000);
