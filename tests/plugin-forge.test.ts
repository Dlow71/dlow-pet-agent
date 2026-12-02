import { expect, test } from 'bun:test';
import { nativeFixture } from './helpers/native-fixture';
test('real Forge writes, full-mode approval denial/acceptance, pinned SHA, after-turn reload and next-turn commands/tools', async () => {
  const result = await nativeFixture('tests/fixtures/plugin-forge-probe.ts');
  expect(result.stdout).toContain('Forge verified: real writes and syntax check, mandatory full-mode approval, denial without residue, SHA pin, path guards, automatic idle reload, next-turn command and actual tool output');
}, 55000);
