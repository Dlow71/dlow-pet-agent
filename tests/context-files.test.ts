import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAllowedContextFiles } from '../packages/agent-adapter/src/context-files';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dlow-context-files-'));
  roots.push(root);
  const project = join(root, 'project'), global = join(root, 'agent');
  mkdirSync(project); mkdirSync(global);
  return { root, project, global };
}

test('context loading honors native precedence, global/project order, deduplication and file removal', () => {
  const { root, project, global } = fixture();
  writeFileSync(join(root, 'AGENTS.md'), 'UNAUTHORIZED_PARENT');
  writeFileSync(join(global, 'CLAUDE.md'), '\uFEFFGLOBAL_RULE');
  writeFileSync(join(project, 'AGENTS.md'), 'BASE_RULE');
  writeFileSync(join(project, 'AGENTS.override.md'), 'OVERRIDE_RULE');
  expect(loadAllowedContextFiles([global, project, project]).map(file => file.content)).toEqual(['GLOBAL_RULE', 'OVERRIDE_RULE']);
  rmSync(join(project, 'AGENTS.override.md'));
  expect(loadAllowedContextFiles([project]).map(file => file.content)).toEqual(['BASE_RULE']);
  rmSync(join(project, 'AGENTS.md'));
  expect(loadAllowedContextFiles([project])).toEqual([]);
  expect(loadAllowedContextFiles([])).toEqual([]);
});

test('context loading refuses directories and oversized files before reading', () => {
  const { project } = fixture();
  mkdirSync(join(project, 'AGENTS.override.md'));
  writeFileSync(join(project, 'AGENTS.md'), 'x'.repeat(1024 * 1024 + 1));
  writeFileSync(join(project, 'CLAUDE.md'), 'SAFE_FALLBACK');
  expect(loadAllowedContextFiles([project]).map(file => file.content)).toEqual(['SAFE_FALLBACK']);
});

// File symlinks require a Windows privilege unavailable in the test environment.
test.skipIf(process.platform === 'win32')('context loading blocks file symlinks outside an authorized root', () => {
  const { root, project } = fixture();
  writeFileSync(join(root, 'private.md'), 'PRIVATE_OUTSIDE_CONTENT');
  symlinkSync(join(root, 'private.md'), join(project, 'AGENTS.override.md'));
  writeFileSync(join(project, 'AGENTS.md'), 'SAFE_RULE');
  expect(loadAllowedContextFiles([project]).map(file => file.content)).toEqual(['SAFE_RULE']);
});
