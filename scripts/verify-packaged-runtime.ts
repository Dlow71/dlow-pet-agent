import { resolve, join } from 'node:path';
import { mkdtemp, cp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { nativeFixture } from '../tests/helpers/native-fixture';

// Copy the shipped Runtime outside the repository so missing dependencies cannot
// resolve accidentally from the developer's node_modules.
const source = resolve(process.argv[2] ?? 'apps/desktop/release/win-unpacked/resources/runtime');
const isolated = await mkdtemp(join(tmpdir(), 'dlow-m4-packaged-runtime-'));
try {
  const resources = join(isolated, 'runtime');
  await cp(source, resources, { recursive: true, verbatimSymlinks: true });
  const info = JSON.parse(await readFile(join(resources, 'runtime-info.json'), 'utf8'));
  assert.equal(info.node, '22.22.0'); assert.equal(info.pi, '1.6.1');
  const catalog = JSON.parse(await readFile(join(resources, 'marketplace/curated.json'), 'utf8'));
  for (const item of catalog.packages) assert.equal(createHash('sha256').update(await readFile(join(resources, 'marketplace', item.tarball))).digest('hex'), item.sha256);
  const result = await nativeFixture('tests/fixtures/builtin-packages-probe.ts', [resources]);
  process.stdout.write(result.stdout);
  console.log(JSON.stringify({ passed: true, source, isolatedFromRepository: true, checks: ['packaged-runtime-node22-pi1.6.1', 'offline-two-tarball-SHA', 'zero-npm-git-install', 'real-plan-approval-and-checkpoint-rollback', 'non-Git-write-and-native-shell'] }));
} finally { await rm(isolated, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
