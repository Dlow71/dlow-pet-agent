import { expect, test } from 'bun:test';
import { nativeFixture } from './helpers/native-fixture';
test('offline council performs real parallel study, guarded reads, cross-examination, verdict, single/multi adaptation, failure and cancellation', async () => {
  const result = await nativeFixture('tests/fixtures/expert-panel-probe.ts', ['council']);
  expect(result.stdout).toContain('Council three-stage multi/single, read-only evidence, path guards, degradation, widgets and cancellation verified');
}, 55000);
