import { expect, test } from 'bun:test';
import { nativeFixture } from './helpers/native-fixture';
test('zero npm/git registry install, real hot reload, granular resources, update, disable and uninstall; malicious archives leave no residue', async () => {
  const result = await nativeFixture('tests/fixtures/marketplace-host-probe.ts');
  expect(result.stdout).toContain('Marketplace verified: search, SHA, lifecycle isolation, commands/tools/skills/prompts, resource filters, update, uninstall; 13 malicious inputs rejected without residue');
}, 55000);
