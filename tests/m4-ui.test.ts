import { test, expect } from 'bun:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
test('M4 renderer exposes tool provenance, safe Fork, and bilingual engine state', async () => {
  const result = await promisify(execFile)(resolve('apps/desktop/resources', process.platform === 'win32' ? 'node.exe' : 'node'), ['--experimental-transform-types', '--disable-warning=ExperimentalWarning', resolve('tests/m4-ui-check.ts')], { timeout: 45000, windowsHide: true });
  expect(result.stdout).toContain('M4 UI verified:');
}, 50000);
