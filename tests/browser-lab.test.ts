import { test, expect } from 'bun:test';
import { resolve } from 'node:path';
import { startBrowserLab } from '../scripts/browser-lab';
test('a fresh browser lab can be checked against the independently generated CSV and receipt', async () => {
  const lab = startBrowserLab(() => {});
  try {
    const child = Bun.spawn(
      [
        resolve('apps/desktop/resources', process.platform === 'win32' ? 'node.exe' : 'node'),
        '--experimental-transform-types',
        '--disable-warning=ExperimentalWarning',
        'tests/browser-lab-check.ts',
        lab.url,
      ],
      { stdout: 'pipe', stderr: 'inherit' },
    );
    const output = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    const result = JSON.parse(output);
    expect(result.footer).toContain(String(lab.expected.total));
    expect(result.receipt).toContain(lab.expected.receipt);
    expect(result.csv).toEqual(lab.expected.csv);
    expect(lab.counts()).toEqual({ submissions: 1, exports: 1, checked: 72 });
  } finally {
    lab.stop();
  }
}, 30000);
