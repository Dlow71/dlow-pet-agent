import { expect, test } from 'bun:test';
import { nativeFixture } from './helpers/native-fixture';
test('Host ProjectTrustStore gates execution before loading and persists trust and revocation', async () => {
  const result = await nativeFixture('tests/fixtures/platform-host-probe.ts', ['trust']);
  expect(result.stdout).toContain('Untrusted project code never executes; native persisted trust enables reload; revocation unloads resources');
}, 50000);
