import { expect, test } from 'bun:test';
import { nativeFixture } from './helpers/native-fixture';
test('SQLite v5 backup, reminder preservation, busy queue, catch-up, Host digest, unattended staging and reviewed /learn', async () => {
  const result = await nativeFixture('tests/fixtures/automations-learner-probe.ts');
  expect(result.stdout).toContain('Automation and learner verified: v4 backup, reminders, busy queue, single catch-up, Run Now, redacted digest, off drafts, review, editor and malicious skill rejection');
}, 55000);
