import { existsSync, readdirSync, lstatSync, readFileSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import type {
  Settings,
  Workspace,
  SkillEntry,
  SkillBinding,
} from '../../../packages/contracts/src/index';
import { Store } from './store';
import { Worker } from './runtime';
import { assert, privateDir, atomicWrite, hash, inside, uuid } from './util';
type RecordEntry = SkillEntry & { editor?: string | null; snapshot: string };
export const commandsAllowed = (s: Settings, w: Workspace | null) =>
  s.accessMode === 'full' || (w ? w.commands : s.capabilities.local !== false);
export class Skills {
  constructor(
    readonly store: Store,
    readonly runtime: Worker,
    readonly resources: string,
  ) {
    this.seed();
  }
  records(): RecordEntry[] {
    return JSON.parse(this.store.get('skills_catalog_v1') ?? '[]');
  }
  save(items: RecordEntry[]) {
    this.store.set('skills_catalog_v1', JSON.stringify(items));
  }
  public(r: RecordEntry): SkillEntry {
    const { editor: _, snapshot: __, ...entry } = r;
    return entry;
  }
  catalog() {
    return this.records().map((r) => this.public(r));
  }
  execution(settings: Settings, workspace: Workspace | null) {
    const root = join(this.store.dataDir, 'agent-workspace');
    const installDir = join(root, '.agents/skills');
    privateDir(installDir);
    const skillDirs: string[] = [];
    if (workspace)
      for (let path = workspace.root; ; path = dirname(path)) {
        skillDirs.push(join(path, '.agents/skills'), join(path, '.pi/skills'));
        if (existsSync(join(path, '.git')) || dirname(path) === path) break;
      }
    skillDirs.push(
      installDir,
      join(homedir(), '.agents/skills'),
      join(homedir(), '.pi/agent/skills'),
    );
    return {
      cwd: workspace?.root ?? root,
      installDir,
      skillDirs,
      commands: commandsAllowed(settings, workspace),
    };
  }
  bindings(settings: Settings, workspace: Workspace | null): SkillBinding[] {
    return this.records()
      .filter(
        (s) =>
          !s.archived &&
          s.mode !== 'off' &&
          !s.issue &&
          s.requirements.every((r) =>
            r === 'commands'
              ? commandsAllowed(settings, workspace)
              : ['office', 'browser', 'computer'].includes(r) &&
                (settings.capabilities as any)[r] === true,
          ),
      )
      .map((s) => ({ ...this.public(s), root: s.snapshot }));
  }
  async refresh(settings: Settings, workspace: Workspace | null) {
    const execution = this.execution(settings, workspace);
    const discovery = await this.runtime.request('skill_discover', {
      directories: execution.skillDirs,
    });
    assert(Array.isArray(discovery.skills), 'Invalid skill discovery result');
    const discovered = discovery.skills;
    const entries = this.records();
    const found = new Set<string>(),
      shadowed = new Set<string>();
    const names = new Set(entries.filter((s) => !s.discovered).map((s) => s.name));
    for (const info of discovered) {
      const sid = `discovered.${hash(info.root)}`;
      if (found.has(sid) || shadowed.has(sid)) continue;
      if (names.has(info.name)) {
        shadowed.add(sid);
        continue;
      }
      names.add(info.name);
      found.add(sid);
      const i = entries.findIndex((s) => s.id === sid),
        old = entries[i];
      if (!old && entries.length >= 100) continue;
      const mode =
        old?.mode ??
        (!info.manualOnly && entries.filter((s) => !s.archived && s.mode === 'auto').length < 20
          ? 'auto'
          : 'manual');
      const next: RecordEntry = {
        ...info,
        id: sid,
        source: 'local',
        mode: info.manualOnly && mode === 'auto' ? 'manual' : mode,
        editor: info.root,
        snapshot: info.root,
        discovered: true,
        archived: old?.archived ?? false,
      };
      delete (next as any).root;
      if (i >= 0) entries[i] = next;
      else entries.push(next);
    }
    for (const s of entries)
      if (s.discovered && !found.has(s.id))
        s.issue = shadowed.has(s.id)
          ? 'skill_shadowed'
          : existsSync(join(s.snapshot, 'SKILL.md'))
            ? 'skill_not_available'
            : 'skill_missing';
    this.save(entries);
    return {
      skills: this.bindings(settings, workspace),
      catalog: this.catalog(),
      diagnostics: discovery.diagnostics,
    };
  }
  private collect(root: string): [string, Buffer][] {
    const files: [string, Buffer][] = [];
    let total = 0;
    const walk = (path: string, relative: string, depth: number) => {
      assert(depth <= 8, 'Skill exceeds directory depth');
      for (const name of readdirSync(path).sort()) {
        assert(
          !['.git', 'node_modules'].includes(name),
          'Import a skill without .git or node_modules',
        );
        const file = join(path, name),
          rel = relative ? `${relative}/${name}` : name;
        const s = lstatSync(file);
        assert(!s.isSymbolicLink(), 'Skill links are not allowed');
        if (s.isDirectory()) walk(file, rel, depth + 1);
        else {
          assert(
            s.isFile() && files.length < 256 && (total += s.size) <= 8 * 1024 * 1024,
            'Skill package exceeds 8 MiB or file limits',
          );
          files.push([rel, readFileSync(file)]);
        }
      }
    };
    assert(
      lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink(),
      'Choose a regular skill folder',
    );
    walk(root, '', 0);
    assert(
      files.some(([p]) => p === 'SKILL.md'),
      'Choose a folder containing SKILL.md',
    );
    return files.sort(([a], [b]) => a.localeCompare(b));
  }
  private write(root: string, files: [string, Buffer][]) {
    privateDir(root);
    let total = 0;
    assert(files.length <= 256, 'Too many skill files');
    for (const [path, bytes] of files) {
      assert(
        path &&
          !path.includes('\\') &&
          !path.includes(':') &&
          path.split('/').every((p) => p && !['.', '..', '.git', 'node_modules'].includes(p)) &&
          path.split('/').length <= 9 &&
          (total += bytes.length) <= 8 * 1024 * 1024,
        'Invalid skill resource',
      );
      atomicWrite(join(root, path), bytes);
    }
  }
  seed() {
    const items = this.records();
    for (const [name, requirement, description] of [
      ['document-workflow', 'office', 'Organize documents and create editable outputs.'],
      ['web-compare', 'browser', 'Compare information and cite visited sources.'],
      [
        'project-review',
        'commands',
        'Inspect a project, make focused changes, and verify results.',
      ],
    ]) {
      const folder = join(this.resources, 'skills', name);
      if (!existsSync(folder)) continue;
      const files = this.collect(folder);
      const digest = createHash('sha256');
      for (const [path, bytes] of files)
        digest.update(path).update('\0').update(String(bytes.length)).update('\0').update(bytes);
      const fingerprint = digest.digest('hex'),
        snapshot = join(this.store.dataDir, 'skills/bundled', fingerprint);
      if (!existsSync(snapshot)) this.write(snapshot, files);
      const sid = `bundled.${name}`,
        old = items.find((s) => s.id === sid);
      const r: RecordEntry = {
        id: sid,
        name,
        description,
        source: 'bundled',
        version: '1.0.0',
        hash: fingerprint,
        mode: old?.mode ?? 'auto',
        requirements: [requirement],
        compatibility: '',
        issue: null,
        manualOnly: false,
        archived: false,
        discovered: false,
        editor: null,
        snapshot,
      };
      const i = items.findIndex((s) => s.id === sid);
      if (i < 0) items.push(r);
      else items[i] = r;
    }
    this.save(items);
  }
  async import(path: string, kind: string) {
    const sid = uuid(),
      editor = join(this.store.dataDir, 'skills/local', sid),
      snapshot = join(this.store.dataDir, 'skills/versions', uuid());
    let files: [string, Buffer][];
    if (kind === 'folder') files = this.collect(path);
    else {
      assert(
        kind === 'zip' && lstatSync(path).isFile() && lstatSync(path).size <= 8 * 1024 * 1024,
        'Invalid skill ZIP',
      );
      const unpacked = await this.runtime.request('skill_unpack', {
        dataBase64: readFileSync(path).toString('base64'),
      });
      files = unpacked.map((f: any) => [f.path, Buffer.from(f.dataBase64, 'base64')]);
    }
    this.write(snapshot, files);
    const info = await this.runtime.request('skill_inspect', { root: snapshot });
    const entries = this.records();
    assert(
      entries.length < 100 && !entries.some((s) => s.name === info.name),
      'Skill limit reached or a skill with this name already exists',
    );
    this.write(editor, files);
    const record: RecordEntry = {
      ...info,
      id: sid,
      source: 'local',
      mode: 'manual',
      editor,
      snapshot,
      archived: false,
      discovered: false,
    };
    entries.push(record);
    this.save(entries);
    return this.public(record);
  }
  async action(
    sid: string,
    action: string,
    mode: string | undefined,
    settings: Settings,
    workspace: Workspace | null,
  ): Promise<any> {
    let entries = this.records();
    const index = entries.findIndex((s) => s.id === sid);
    assert(index >= 0, 'Skill is not installed');
    const s = entries[index];
    if (action === 'content') {
      const path = inside(s.snapshot, join(s.snapshot, 'SKILL.md'));
      assert(lstatSync(path).size <= 65536, 'Skill content exceeds 64 KiB');
      return { text: readFileSync(path, 'utf8') };
    }
    if (action === 'refresh') {
      if (s.discovered) {
        await this.refresh(settings, workspace);
        return this.catalog().find((s) => s.id === sid);
      }
      assert(s.editor, 'Bundled skills update with the application');
      const snapshot = join(this.store.dataDir, 'skills/versions', uuid());
      this.write(snapshot, this.collect(s.editor));
      const info = await this.runtime.request('skill_inspect', { root: snapshot });
      assert(!entries.some((r) => r.id !== sid && r.name === info.name), 'Duplicate skill name');
      entries[index] = {
        ...s,
        ...info,
        snapshot,
        mode: info.manualOnly && s.mode === 'auto' ? 'manual' : s.mode,
      };
    } else if (action === 'mode') {
      assert(mode && ['auto', 'manual', 'off'].includes(mode), 'Invalid skill mode');
      assert(!s.manualOnly || mode !== 'auto', 'This skill supports manual use only');
      if (mode === 'auto')
        assert(
          entries.filter((r) => r.id !== sid && !r.archived && r.mode === 'auto').length < 20,
          'At most 20 automatic skills',
        );
      s.mode = mode as SkillEntry['mode'];
    } else if (['remove', 'restore'].includes(action)) {
      assert(s.source === 'local', 'Bundled skills can be disabled but not removed');
      if (action === 'restore' && s.mode === 'auto')
        assert(
          entries.filter((r) => r.id !== sid && !r.archived && r.mode === 'auto').length < 20,
          'At most 20 automatic skills',
        );
      s.archived = action === 'remove';
    } else throw new Error('Unknown skill action');
    this.save(entries);
    return this.public(entries[index]);
  }
}
