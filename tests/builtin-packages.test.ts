import { expect, test } from 'bun:test';
import { nativeFixture } from './helpers/native-fixture';
test('offline standard packages enforce plan approval and restore real Git snapshots while preserving HEAD and index', async () => {
  const result = await nativeFixture('tests/fixtures/builtin-packages-probe.ts');
  expect(result.stdout).toContain('Offline Pi packages verified: plan blocks writes, persists/reloads, select+confirm approval, real checkpoint/rollback, safety snapshot, original HEAD/index and ignored files preserved');
}, 55000);
