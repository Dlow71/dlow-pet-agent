import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, mkdir, writeFile, rm, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from '../packages/capabilities/node_modules/fflate/esm/index.mjs';
import {
  inspectSkill,
  unpackSkill,
  createSkillSupport,
  discoverSkills,
} from '../packages/agent-adapter/src/skills';

const directories: string[] = [];
afterEach(async () => {
  while (directories.length) await rm(directories.pop()!, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dlow-skill-'));
  directories.push(root);
  await writeFile(
    join(root, 'SKILL.md'),
    '---\nname: fixture-workflow\ndescription: Test a precise document workflow.\nmetadata:\n  version: "1.0.0"\n---\nFollow the UNIQUE_SKILL_RULE. Read references/checklist.md.\n',
  );
  await mkdir(join(root, 'references'));
  await writeFile(
    join(root, 'references/checklist.md'),
    'Verify the actual output before reporting success.',
  );
  return root;
}

test('skill packages refresh by content, freeze activation resources, and respect manual/off modes', async () => {
  const root = await fixture();
  const metadata = await inspectSkill(root);
  const binding = {
    ...metadata,
    root,
    id: 'local.fixture',
    source: 'local' as const,
    mode: 'manual' as const,
  };
  const activated: string[] = [];
  const automatic = createSkillSupport([binding], 'Help me', () => {});
  expect(automatic.catalog).not.toContain('fixture-workflow');
  await expect(automatic.tools[0].execute('tool', { name: binding.name })).rejects.toThrow(
    'explicit',
  );
  const support = createSkillSupport(
    [binding],
    '/skill:fixture-workflow prepare a report',
    (skill) => activated.push(skill.id),
  );
  await support.prepare();
  expect(support.prompt).toBe('prepare a report');
  expect(JSON.stringify(support.project([]))).toContain('UNIQUE_SKILL_RULE');
  await writeFile(join(root, 'references/checklist.md'), 'Edited after activation.');
  const resource: any = await support.tools[1].execute('tool', {
    name: binding.name,
    path: 'references/checklist.md',
  });
  expect(resource.content[0].text).toContain('actual output');
  expect(activated).toEqual(['local.fixture']);
  await expect(
    support.tools[1].execute('tool', { name: binding.name, path: '../../secret' }),
  ).rejects.toThrow('not allowed');
  const refreshed = await inspectSkill(root);
  expect(refreshed.hash).not.toBe(metadata.hash);
  await expect(
    createSkillSupport([binding], '/skill:fixture-workflow report', () => {}).prepare(),
  ).rejects.toThrow('refresh');
  await expect(
    createSkillSupport(
      [{ ...binding, mode: 'off' }],
      '/skill:fixture-workflow report',
      () => {},
    ).prepare(),
  ).rejects.toThrow('unavailable');
  const renewed = createSkillSupport(
    [{ ...binding, ...refreshed }],
    '/skill:fixture-workflow report',
    () => {},
  );
  await renewed.prepare();
  expect(
    (
      (await renewed.tools[1].execute('tool', {
        name: binding.name,
        path: 'references/checklist.md',
      })) as any
    ).content[0].text,
  ).toContain('Edited');
});

test('Skill ZIP decoding rejects traversal, oversized payloads and multiple skill roots', async () => {
  const main = strToU8(
    '---\nname: portable\ndescription: Portable workflow.\n---\nWork carefully.',
  );
  const encoded = Buffer.from(
    zipSync({ 'package/SKILL.md': main, 'package/references/a.md': strToU8('Reference') }),
  ).toString('base64');
  expect((await unpackSkill(encoded)).map((file) => file.path).sort()).toEqual([
    'SKILL.md',
    'references/a.md',
  ]);
  await expect(
    unpackSkill(Buffer.from(zipSync({ '../escape': main, 'SKILL.md': main })).toString('base64')),
  ).rejects.toThrow();
  await expect(
    unpackSkill(
      Buffer.from(zipSync({ 'a/SKILL.md': main, 'b/SKILL.md': main })).toString('base64'),
    ),
  ).rejects.toThrow('exactly one');
  await expect(
    unpackSkill(
      Buffer.from(
        zipSync({ 'SKILL.md': main, 'assets/large.txt': new Uint8Array(8 * 1024 * 1024 + 1) }),
      ).toString('base64'),
    ),
  ).rejects.toThrow();
});

test('script skills require command tools, ignore generated caches, and reject resource symlinks', async () => {
  const root = await fixture();
  await mkdir(join(root, 'scripts'));
  await writeFile(join(root, 'scripts/run.js'), 'throw new Error("must never execute");');
  const inspected = await inspectSkill(root);
  expect(inspected.issue).toBeNull();
  expect(inspected.requirements).toContain('commands');
  await mkdir(join(root, '__pycache__'));
  await writeFile(join(root, '__pycache__/ignored.pyc'), 'generated');
  await mkdir(join(root, '.git'));
  await writeFile(join(root, '.git/config'), 'local git config');
  expect((await inspectSkill(root)).hash).toBe(inspected.hash);
  expect((await discoverSkills([root, root])).skills).toHaveLength(1);
  if (process.platform !== 'win32') {
    await symlink('/etc/hosts', join(root, 'references/outside.md'));
    await expect(inspectSkill(root)).rejects.toThrow('symbolic link');
  }
});

test('standard directory discovery follows skill aliases once and reports invalid packages', async () => {
  const root = await fixture();
  const library = await mkdtemp(join(tmpdir(), 'dlow-skill-library-'));
  directories.push(library);
  await mkdir(join(library, 'invalid'));
  await writeFile(join(library, 'invalid/SKILL.md'), 'Missing required metadata.');
  if (process.platform !== 'win32') {
    await symlink(root, join(library, 'alias'));
    await symlink(library, join(library, 'loop'));
  }
  const result = await discoverSkills([library, root]);
  expect(result.skills).toHaveLength(1);
  expect(result.skills[0].root).toBe(await realpath(root));
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0].path).toContain('invalid');
  expect(result.diagnostics[0].error).toContain('metadata');
});
