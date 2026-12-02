import { expect, test } from 'bun:test';
import { nativeFixture } from './helpers/native-fixture';
test('real external extension bridges dialogs, widgets, status, toast and tools through the native Host', async () => {
  const result = await nativeFixture('tests/fixtures/platform-host-probe.ts', ['ui']);
  expect(result.stdout).toContain('Extension UI Host-Runtime flow, real tool hooks, timeout, signal, cancellation, exit and URL policy verified');
}, 50000);
