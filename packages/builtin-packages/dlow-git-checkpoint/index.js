import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, writeFileSync, unlinkSync, realpathSync, mkdtempSync, rmSync, chmodSync } from 'node:fs';
import { join, resolve, relative, dirname, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

const mutating = new Set(['write', 'edit', 'write_file', 'edit_file', 'apply_patch', 'bash', 'powershell']);
export default function checkpoints(pi) {
  let points = [], captured = false;
  const git = (cwd, args, env, input) => execFileSync('git', ['-C', cwd, ...args], { env: env ?? process.env, input, windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  const rootAt = cwd => resolve(git(cwd, ['rev-parse', '--show-toplevel']).toString().trim());
  const tryRootAt = cwd => { try { return rootAt(cwd); } catch { return undefined; } };
  const noRepo = '当前目录不是 Git 仓库，代码快照未启用；文件和命令仍可正常执行。 / This directory is not a Git repository. Checkpoints are inactive; files and commands remain available.';
  function snapshot(ctx, label, strict = false) {
    const root = rootAt(ctx.cwd), temp = mkdtempSync(join(tmpdir(), 'dlow-index-'));
    try {
      const index = join(temp, 'index'), env = { ...process.env, GIT_INDEX_FILE: index };
      git(root, ['read-tree', '--empty'], env);
      const paths = [...new Set(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).toString().split('\0').filter(Boolean))];
      const excluded = [];
      const files = paths.flatMap(path => {
        let target;
        try { target = safePath(root, path); } catch (error) { if (!String(error.message).includes('symlinks')) throw error; excluded.push(path); return []; }
        if (!existsSync(target)) return [];
        const stat = lstatSync(target); if (!stat.isFile() || stat.nlink !== 1) { excluded.push(path); return []; }
        return [{ path, mode: stat.mode & 0o111 ? '100755' : '100644' }];
      });
      if (excluded.length) {
        const message = `快照未包含链接、子模块或特殊文件，无法安全回滚；普通文件操作可继续。 / Links, submodules or special files were excluded; rollback is unavailable, regular file operations may continue: ${excluded.slice(0, 5).join(', ')}${excluded.length > 5 ? '…' : ''}`;
        if (strict) throw Error(message);
        ctx.ui.notify(message, 'warning');
      }
      const records = [];
      for (let i = 0; i < files.length; i += 32) {
        const batch = files.slice(i, i + 32), objects = git(root, ['hash-object', '-w', '--no-filters', '--', ...batch.map(file => file.path)]).toString().trim().split('\n');
        if (objects.length !== batch.length) throw Error('Incomplete checkpoint objects');
        records.push(...batch.map((file, j) => `${file.mode} ${objects[j].trim()}\t${file.path}\0`));
      }
      git(root, ['update-index', '-z', '--index-info'], env, Buffer.from(records.join('')));
      const tree = git(root, ['write-tree'], env).toString().trim(), id = randomUUID();
      git(root, ['update-ref', `refs/dlow/checkpoints/${id}`, tree]);
      const point = { id, root, tree, label, excluded, at: Date.now() }; points.push(point); pi.appendEntry('dlow-checkpoint', point); return point;
    } finally { rmSync(temp, { recursive: true, force: true }); }
  }
  function entries(point) {
    return git(point.root, ['ls-tree', '-rz', '--full-tree', point.tree]).toString().split('\0').filter(Boolean).map(line => { const tab = line.indexOf('\t'); const [mode, type, object] = line.slice(0, tab).split(' '); return { mode, type, object, path: line.slice(tab + 1) }; });
  }
  function safePath(root, path) {
    if (!path || path.includes('\\') || path.includes(':') || path.split('/').some(p => !p || p === '..' || p === '.' || p.toLowerCase() === '.git') || isAbsolute(path)) throw Error('Unsafe checkpoint path');
    const target = resolve(root, path), rel = relative(root, target); if (rel.startsWith('..') || isAbsolute(rel)) throw Error('Unsafe checkpoint path');
    let cursor = target; while (cursor !== root) { let stat; try { stat = lstatSync(cursor); } catch (error) { if (error.code !== 'ENOENT') throw error; } if (stat?.isSymbolicLink()) throw Error('Checkpoint restore refuses symlinks'); const parent = dirname(cursor); if (parent === cursor) throw Error('Checkpoint path escapes root'); cursor = parent; } return target;
  }
  function restore(ctx, point) {
    if (realpathSync(rootAt(ctx.cwd)) !== realpathSync(point.root)) throw Error('Checkpoint belongs to a different project');
    if (point.excluded?.length) throw Error('快照不完整，无法安全回滚。 / This checkpoint is incomplete; safe rollback is unavailable.');
    const before = snapshot(ctx, '恢复前安全快照 / Before rollback', true);
    const target = entries(point), current = entries(before), wanted = new Set(target.map(e => e.path));
    // Validate and read every blob before the first workspace write. No HEAD/index changes.
    const writes = target.map(e => { if (!['100644', '100755'].includes(e.mode) || e.type !== 'blob') throw Error('Checkpoint contains unsupported links or submodules'); const path = safePath(point.root, e.path); if (existsSync(path) && (!lstatSync(path).isFile() || lstatSync(path).nlink !== 1)) throw Error('Checkpoint restore refuses linked files'); return { path, mode: e.mode === '100755' ? 0o755 : 0o644, data: git(point.root, ['cat-file', 'blob', e.object]) }; });
    const deletes = current.filter(e => !wanted.has(e.path)).map(e => safePath(point.root, e.path));
    for (const path of deletes) if (existsSync(path)) { if (!lstatSync(path).isFile()) throw Error('Checkpoint path is not a regular file'); unlinkSync(path); }
    for (const file of writes) { mkdirSync(dirname(file.path), { recursive: true }); writeFileSync(file.path, file.data); if (process.platform !== 'win32') chmodSync(file.path, file.mode); }
    ctx.ui.notify('已恢复；恢复前的内容也已保存为快照。 / Restored; previous files remain in a safety checkpoint.');
  }
  pi.on('session_start', (_e, ctx) => { points = ctx.sessionManager.getBranch().filter(e => e.type === 'custom' && e.customType === 'dlow-checkpoint').map(e => e.data); });
  pi.on('agent_start', () => { captured = false; });
  pi.on('tool_call', (event, ctx) => { if (!captured && mutating.has(event.toolName)) { if (!tryRootAt(ctx.cwd)) return; try { snapshot(ctx, '编辑前 / Before edit'); captured = true; } catch (e) { return { block: true, reason: 'Git 快照失败，已阻止修改 / Git checkpoint failed: ' + String(e.message) }; } } });
  function available(ctx) {
    const root = tryRootAt(ctx.cwd); if (!root) { ctx.ui.notify(noRepo, 'info'); return []; }
    const rows = points.filter(p => p.root === root);
    if (!rows.length) ctx.ui.notify('尚无代码快照；首次编辑前会自动创建。 / No checkpoints yet. One will be created before the first edit.', 'info');
    return rows;
  }
  const guarded = handler => async (args, ctx) => { try { await handler(args, ctx); } catch (error) { ctx.ui.notify('代码快照操作未完成 / Checkpoint operation could not complete: ' + String(error.message), 'warning'); } };
  pi.registerCommand('checkpoints', { description: '查看代码快照 / List checkpoints', handler: guarded(async (_args, ctx) => { const rows = available(ctx); if (!rows.length) return; const choice = await ctx.ui.select('代码快照 / Checkpoints', rows.map(p => `${p.id} ${p.label}`)); const point = rows.find(p => choice?.startsWith(p.id)); if (point) ctx.ui.notify(git(point.root, ['diff', '--stat', point.tree]).toString() || '无差异 / No changes'); }) });
  pi.registerCommand('rollback', { description: '安全恢复代码 / Restore checkpoint', handler: guarded(async (_args, ctx) => { const rows = available(ctx); if (!rows.length) return; const choice = await ctx.ui.select('选择恢复点 / Restore checkpoint', rows.map(p => `${p.id} ${p.label}`)); const point = rows.find(p => choice?.startsWith(p.id)); if (!point) return; if (await ctx.ui.confirm('恢复工作区 / Restore workspace', '将先保存当前内容，再恢复选中快照（含未跟踪文件）；Git 暂存区和 HEAD 保持原样。 / Save current files, then restore the selected snapshot including untracked files; preserve index and HEAD.')) restore(ctx, point); }) });
}
