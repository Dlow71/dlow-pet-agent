import { resolve, join } from 'node:path';
import { mkdtemp, cp, readFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { packageStorage } from './build-storage';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { nativeFixture } from '../tests/helpers/native-fixture';

// Copy the shipped Runtime outside the repository so missing dependencies cannot
// resolve accidentally from the developer's node_modules.
const storage = packageStorage(resolve(import.meta.dir, '..'));
const source = resolve(process.argv[2] ?? join(storage?.output(true, false) ?? 'apps/desktop/release', 'win-unpacked/resources/runtime'));
const isolated = await mkdtemp(join(storage?.temp ?? tmpdir(), 'dlow-m5-packaged-runtime-'));
try {
  const resources = join(isolated, 'runtime');
  await cp(source, resources, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  const info = JSON.parse(await readFile(join(resources, 'runtime-info.json'), 'utf8'));
  assert.equal(info.node, '22.22.0'); assert.equal(info.pi, '1.6.1');
  const catalog = JSON.parse(await readFile(join(resources, 'marketplace/curated.json'), 'utf8'));
  const offline = catalog.packages.filter((item: any) => item.tarball);
  assert.equal(offline.length, 5);
  for (const item of offline) assert.equal(createHash('sha256').update(await readFile(join(resources, 'marketplace', item.tarball))).digest('hex'), item.sha256);
  for (const [entry, args] of [
    ['builtin-packages-probe.ts', [resources]], ['expert-panel-probe.ts', ['full', resources]],
    ['automations-learner-probe.ts', [resources]], ['plugin-forge-probe.ts', [resources]], ['packaged-mcp-probe.ts', [resources]],
  ] as [string, string[]][]) {
    const result = await nativeFixture('tests/fixtures/' + entry, args, resources);
    process.stdout.write(result.stdout);
  }
  console.log(JSON.stringify({ passed: true, source, isolatedFromRepository: true, offline: offline.map(({ name, sha256 }: any) => ({ name, sha256 })), checks: ['packaged-node22-pi1.6.1', 'five-offline-tarball-SHA', 'real-plan-checkpoint', 'expert-three-stages', 'Run-Now-pending-review-and-learn', 'Forge-full-approval-and-next-turn-use', 'real-stdio-MCP-direct-deferred-codemode'] }));
} finally { await rm(isolated, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
