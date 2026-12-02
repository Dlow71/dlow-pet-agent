import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, linkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import checkpoints from '../packages/builtin-packages/dlow-git-checkpoint/index.js';

test('checkpoint hooks allow non-Git write/bash and warn about partial trees without permitting unsafe rollback', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dlow-checkpoint-edge-'));
  const events: any = {}, commands: any = {}, notices: string[] = [], entries: any[] = [];
  let selects = 0;
  checkpoints({ on: (name: string, fn: any) => events[name] = fn, registerCommand: (name: string, value: any) => commands[name] = value, appendEntry: (_name: string, point: any) => entries.push(point) });
  const ctx: any = { cwd, ui: { notify: (message: string) => notices.push(message), select: async (_title: string, options: string[]) => { selects++; return options[0]; }, confirm: async () => true } };
  const git = (...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });
  try {
    for (const toolName of ['write', 'bash', 'powershell']) expect(await events.tool_call({ toolName }, ctx)).toBeUndefined();
    const bash = process.platform === 'win32' ? ['D:/git/Git/bin/bash.exe', join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git/bin/bash.exe')].find(existsSync) : 'bash';
    if (!bash) throw Error('Git Bash is required for the real non-Git bash regression');
    execFileSync(bash, ['--noprofile', '--norc', '-c', 'echo real-bash > bash.txt'], { cwd });
    for (const name of ['checkpoints', 'rollback']) await commands[name].handler('', ctx);
    expect(selects).toBe(0); expect(notices.join('\n')).toContain('not a Git repository');
    git('init'); writeFileSync(join(cwd, 'regular.txt'), 'safe'); linkSync(join(cwd, 'regular.txt'), join(cwd, 'linked.txt'));
    expect(await events.tool_call({ toolName: 'write' }, ctx)).toBeUndefined();
    expect(entries[0].excluded).toContain('linked.txt'); expect(notices.join('\n')).toContain('special files were excluded');
    await commands.rollback.handler('', ctx); expect(notices.at(-1)).toContain('incomplete');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
