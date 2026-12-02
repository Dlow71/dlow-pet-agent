import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
test('marketplace renderer exposes four sections, consent, granular controls and bilingual responsive layouts', async () => {
  const result = await new Promise<{ code: number | null; output: string }>((done, reject) => {
    const child = spawn(resolve('apps/desktop/resources', process.platform === 'win32' ? 'node.exe' : 'node'), ['--experimental-transform-types', '--disable-warning=ExperimentalWarning', resolve('tests/marketplace-ui-check.ts')], { stdio: 'pipe', timeout: 45000 });
    let output = ''; child.stdout.on('data', chunk => output += chunk); child.stderr.on('data', chunk => output += chunk); child.once('error', reject); child.once('close', code => done({ code, output }));
  });
  expect(result.code, result.output).toBe(0); expect(result.output).toContain('Marketplace UI passed');
}, 55000);
