import { interruptPendingMessages, projectSessionJsonl } from '../../../packages/contracts/src/session-projection';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import type {
  Reminder,
  Workspace,
  Session,
  ProviderSettings,
  ContextUsage,
} from '../../../packages/contracts/src/index';
import { assert, id, uuid, text, privateDir, inside } from './util';

type Row = Record<string, any>;
const reminderColumns = 'id,title,due_at AS dueAt,status,revision,created_at AS createdAt';
const workspaceColumns = 'w.id,w.root,w.name,w.commands';
export class Store {
  readonly db: DatabaseSync;
  constructor(readonly dataDir: string) {
    privateDir(dataDir);
    privateDir(join(dataDir, 'sessions'));
    const path = join(dataDir, 'companion.sqlite');
    const existed = existsSync(path);
    this.db = new DatabaseSync(path);
    const version = Number(this.one('PRAGMA user_version')!.user_version);
    if (version > 5) {
      this.db.close();
      throw new Error(
        'This database was created by a newer application. Install that version or restore a backup.',
      );
    }
    if (existed && version < 5)
      this.backup(join(dataDir, `before-schema-${version}-${uuid()}.sqlite`));
    let migrationBackup: string | undefined;
    if (
      existed &&
      (!this.one("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'") ||
        !this.get('electron_migration_backup'))
    ) {
      migrationBackup = join(dataDir, `before-electron-${uuid()}.sqlite`);
      this.backup(migrationBackup);
    }
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reminders(id TEXT PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,title TEXT NOT NULL,due_at INTEGER NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL,created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS reminders_due ON reminders(status,due_at);
      CREATE TABLE IF NOT EXISTS reminder_occurrences(reminder_id TEXT NOT NULL,revision INTEGER NOT NULL,delivered_at INTEGER NOT NULL,PRIMARY KEY(reminder_id,revision));
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS archived_sessions(session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,title TEXT NOT NULL,archived_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,extension TEXT NOT NULL,path TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,created_at INTEGER NOT NULL,operation_id TEXT UNIQUE,extracted_text TEXT);
      CREATE INDEX IF NOT EXISTS assets_session ON assets(session_id,created_at);
      CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY,root TEXT NOT NULL UNIQUE,name TEXT NOT NULL,commands INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS session_workspaces(session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT);
      CREATE INDEX IF NOT EXISTS sessions_by_workspace ON session_workspaces(workspace_id);
      CREATE TABLE IF NOT EXISTS conversation_drafts(id TEXT PRIMARY KEY,workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,status TEXT NOT NULL,error TEXT);
      CREATE TABLE IF NOT EXISTS project_trust(root TEXT PRIMARY KEY,decision INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS installed_packages(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE,metadata TEXT NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS automations(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,prompt TEXT NOT NULL,schedule_type TEXT NOT NULL,run_at_ms INTEGER,daily_time TEXT,timezone TEXT NOT NULL,workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,enabled INTEGER NOT NULL DEFAULT 1,allow_commands INTEGER NOT NULL DEFAULT 0,next_run_at INTEGER,last_run_at INTEGER,last_status TEXT,last_session_id TEXT,last_error TEXT,created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS automations_due ON automations(enabled,next_run_at);
      CREATE TABLE IF NOT EXISTS automation_runs(id TEXT PRIMARY KEY,automation_id TEXT REFERENCES automations(id) ON DELETE SET NULL,session_id TEXT,status TEXT NOT NULL,summary TEXT,staged_skills_count INTEGER NOT NULL DEFAULT 0,started_at INTEGER NOT NULL,finished_at INTEGER,error TEXT);
      CREATE TABLE IF NOT EXISTS automation_sessions(session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,automation_id TEXT);
      UPDATE runs SET status='interrupted' WHERE status IN ('starting','running');
      UPDATE automation_runs SET status='interrupted',error='Application stopped during automation' WHERE status='running';
      UPDATE automations SET last_status='interrupted',last_error='Application stopped during automation' WHERE last_status='running';
      CREATE TABLE IF NOT EXISTS office_versions(id TEXT PRIMARY KEY,owner TEXT NOT NULL,source TEXT NOT NULL,created INTEGER NOT NULL,kind TEXT NOT NULL,base TEXT NOT NULL,checksum TEXT NOT NULL,data BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS office_by_source ON office_versions(owner,source);
      CREATE TABLE IF NOT EXISTS office_source_pins(
        asset_id TEXT UNIQUE REFERENCES assets(id) ON DELETE CASCADE,
        workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
        relative_path TEXT,
        UNIQUE(workspace_id,relative_path),
        CHECK ((asset_id IS NOT NULL AND workspace_id IS NULL AND relative_path IS NULL)
          OR (asset_id IS NULL AND workspace_id IS NOT NULL AND relative_path IS NOT NULL))
      );
      CREATE TABLE IF NOT EXISTS office_origins(
        output_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
        asset_id TEXT REFERENCES assets(id) ON DELETE CASCADE,
        workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
        relative_path TEXT, checksum TEXT NOT NULL,
        CHECK ((asset_id IS NOT NULL AND workspace_id IS NULL AND relative_path IS NULL)
          OR (asset_id IS NULL AND workspace_id IS NOT NULL AND relative_path IS NOT NULL))
      );
      PRAGMA user_version=5; COMMIT;`);
    if (this.get('workspace_catalog_version') !== '1')
      this.transaction(() => {
        for (const r of this.all(
          "SELECT s.id,v.value FROM sessions s JOIN settings v ON v.key='workspace:' || s.id",
        )) {
          const w = JSON.parse(r.value);
          if (!w) continue;
          assert(typeof w.root === 'string' && w.root, 'Workspace settings are damaged');
          this.run(
            'INSERT INTO workspaces VALUES(?,?,?,?,?) ON CONFLICT(root) DO UPDATE SET commands=workspaces.commands AND excluded.commands',
            uuid(),
            w.root,
            w.name || w.root,
            Number(w.commands === true),
            Date.now(),
          );
          this.run(
            'INSERT OR REPLACE INTO session_workspaces SELECT ?,id FROM workspaces WHERE root=?',
            r.id,
            w.root,
          );
        }
        this.set('workspace_catalog_version', '1');
      });
    if (!this.get('activeSessionId') || !this.exists(this.get('activeSessionId')!))
      this.beginDraft();
    if (migrationBackup) this.set('electron_migration_backup', migrationBackup);
  }
  one(sql: string, ...args: any[]): Row | undefined {
    return this.db.prepare(sql).get(...args) as Row | undefined;
  }
  all(sql: string, ...args: any[]): Row[] {
    return this.db.prepare(sql).all(...args) as Row[];
  }
  run(sql: string, ...args: any[]) {
    return this.db.prepare(sql).run(...args);
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  backup(path: string) {
    this.db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
  }
  close() {
    this.db.close();
  }
  get(key: string): string | undefined {
    return this.one('SELECT value FROM settings WHERE key=?', key)?.value;
  }
  set(key: string, value: string) {
    this.run(
      'INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      key,
      value,
    );
  }
  exists(session: string, includeArchived = true): boolean {
    id(session);
    return !!this.one(
      `SELECT id FROM sessions WHERE id=? ${includeArchived ? '' : 'AND id NOT IN (SELECT session_id FROM archived_sessions)'} UNION ALL SELECT id FROM conversation_drafts WHERE id=?`,
      session,
      session,
    );
  }
  requireSession(session: string) {
    assert(this.exists(session, false), 'Conversation does not exist');
  }
  beginDraft(workspace: string | null = null): string {
    if (workspace)
      assert(
        this.workspaces().some((w) => w.id === workspace),
        'Workspace does not exist',
      );
    let value = this.one(
      'SELECT id FROM conversation_drafts WHERE workspace_id IS ? ORDER BY created_at DESC LIMIT 1',
      workspace,
    )?.id;
    if (!value) {
      value = uuid();
      this.run('INSERT INTO conversation_drafts VALUES(?,?,?)', value, workspace, Date.now());
    }
    this.set('activeSessionId', value);
    return value;
  }
  materialize(session: string) {
    this.transaction(() => {
      this.run(
        "INSERT INTO sessions SELECT id,'',created_at FROM conversation_drafts WHERE id=?",
        session,
      );
      this.run(
        'INSERT INTO session_workspaces SELECT id,workspace_id FROM conversation_drafts WHERE id=? AND workspace_id IS NOT NULL',
        session,
      );
      this.run('DELETE FROM conversation_drafts WHERE id=?', session);
    });
  }
  workspaces(): Workspace[] {
    return this.all(`SELECT ${workspaceColumns} FROM workspaces w ORDER BY created_at DESC,id`).map(
      (w) => ({ ...w, commands: !!w.commands }) as Workspace,
    );
  }
  workspace(session: string): Workspace | null {
    this.requireSession(session);
    const w = this.one(
      `SELECT ${workspaceColumns} FROM workspaces w JOIN (SELECT session_id,workspace_id FROM session_workspaces UNION ALL SELECT id,workspace_id FROM conversation_drafts) s ON w.id=s.workspace_id WHERE s.session_id=?`,
      session,
    );
    return w ? ({ ...w, commands: !!w.commands } as Workspace) : null;
  }
  registerWorkspace(root: string, name: string) {
    this.run(
      'INSERT INTO workspaces VALUES(?,?,?,0,?) ON CONFLICT(root) DO NOTHING',
      uuid(),
      root,
      name,
      Date.now(),
    );
    return this.workspaces().find((w) => w.root === root)!;
  }
  bindWorkspace(session: string, workspace: string | null) {
    this.requireSession(session);
    if (workspace)
      assert(
        this.workspaces().some((w) => w.id === id(workspace)),
        'Workspace does not exist',
      );
    if (this.one('SELECT id FROM conversation_drafts WHERE id=?', session))
      this.run('UPDATE conversation_drafts SET workspace_id=? WHERE id=?', workspace, session);
    else if (workspace)
      this.run(
        'INSERT INTO session_workspaces VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET workspace_id=excluded.workspace_id',
        session,
        workspace,
      );
    else this.run('DELETE FROM session_workspaces WHERE session_id=?', session);
  }
  removeWorkspace(workspace: string) {
    id(workspace);
    this.transaction(() => {
      this.run('DELETE FROM session_workspaces WHERE workspace_id=?', workspace);
      this.run('DELETE FROM office_versions WHERE owner=?', workspace);
      this.run('DELETE FROM settings WHERE key=?', 'office-note:' + workspace);
      this.run('DELETE FROM settings WHERE key GLOB ?', 'office-feedback:' + workspace + ':*');
      this.run('DELETE FROM workspaces WHERE id=?', workspace);
    });
  }
  private transcriptPath(session: string): string | undefined {
    id(session);
    const root = join(this.dataDir, 'sessions');
    for (const extension of ['jsonl', 'json']) {
      const file = join(root, `${session}.${extension}`);
      if (existsSync(file)) return inside(root, file);
    }
  }
  private readDocument(path: string): Row {
    try {
      const bytes = readFileSync(path, 'utf8');
      const data = path.endsWith('.jsonl') ? projectSessionJsonl(bytes) : JSON.parse(bytes);
      if (!data || !Array.isArray(data.messages) || data.messages.some((m: any) =>
        !m || typeof m.text !== 'string' || !['user', 'assistant', 'tool'].includes(m.role)))
        throw new Error('Invalid conversation messages');
      return data;
    } catch {
      throw new Error('A conversation file is damaged; it has been preserved for recovery');
    }
  }
  document(session: string): Row | null {
    const path = this.transcriptPath(session);
    return path ? this.readDocument(path) : null;
  }
  // Reuse display data for unchanged transcripts across frequent host refreshes.
  // Never retain native entries (which may contain image bytes) in this cache.
  private displayCache = new Map<string, { key: string; data: Partial<Session> }>();
  private display(session: string, provider: ProviderSettings, live: boolean): Partial<Session> {
    try {
      const file = this.transcriptPath(session);
      if (!file) {
        this.displayCache.delete(session);
        return {};
      }
      const stat = statSync(file, { bigint: true });
      const key = [file, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, live,
        provider.contextWindow, provider.maxTokens].join('|');
      const cached = this.displayCache.get(session);
      if (cached?.key === key) return cached.data;
      const d = this.readDocument(file);
      const messages = d.messages;
      if (!live) interruptPendingMessages(messages);
      const data = { title: d.title, createdAt: d.createdAt, updatedAt: d.updatedAt,
        messages, usedSkills: d.usedSkills, contextUsage: contextUsage(d, provider) };
      this.displayCache.set(session, { key, data });
      return data;
    } catch {
      // A damaged or temporarily unreadable file must not block the entire app.
      // Strict document() reads still fail. Never rewrite the original here.
      this.displayCache.delete(session);
      return { historyUnavailable: true };
    }
  }
  sessions(provider: ProviderSettings, runningSessionId?: string): Session[] {
    const active = this.get('activeSessionId')!;
    const sessions = this.all(
      `SELECT s.id,s.title,s.created_at AS createdAt, w.id AS workspaceId,
              w.root,w.name,w.commands, a.session_id AS linkedAutomation,a.automation_id
       FROM sessions s
       LEFT JOIN session_workspaces sw ON sw.session_id=s.id
       LEFT JOIN workspaces w ON w.id=sw.workspace_id
       LEFT JOIN automation_sessions a ON a.session_id=s.id
       WHERE s.id NOT IN (SELECT session_id FROM archived_sessions)
       ORDER BY (s.id=?) DESC,s.created_at DESC LIMIT 100`,
      active,
    ).map((r) => {
      const d = this.display(r.id, provider, r.id === runningSessionId);
      return {
        id: r.id,
        title: d.title ?? r.title,
        createdAt: d.createdAt ?? r.createdAt,
        updatedAt: d.updatedAt ?? r.createdAt,
        messages: d.messages ?? [],
        usedSkills: d.usedSkills,
        contextUsage: d.contextUsage,
        ...(d.historyUnavailable ? { historyUnavailable: true } : {}),
        workspace: r.workspaceId ? { id: r.workspaceId, root: r.root, name: r.name, commands: !!r.commands } : null,
        automationId: r.linkedAutomation ? r.automation_id : undefined,
      } as Session;
    });
    const visible = new Set(sessions.map(s => s.id));
    for (const key of this.displayCache.keys()) if (!visible.has(key)) this.displayCache.delete(key);
    const d = this.one(
      'SELECT id,created_at AS createdAt FROM conversation_drafts WHERE id=?',
      active,
    );
    if (d)
      sessions.unshift({
        id: d.id,
        isDraft: true,
        title: '',
        createdAt: d.createdAt,
        updatedAt: d.createdAt,
        messages: [],
        workspace: this.workspace(d.id),
      });
    return sessions;
  }
  archived() {
    return this.all(
      'SELECT a.session_id AS id,a.title,a.archived_at AS archivedAt,w.name AS workspaceName FROM archived_sessions a LEFT JOIN session_workspaces s ON a.session_id=s.session_id LEFT JOIN workspaces w ON w.id=s.workspace_id ORDER BY a.archived_at DESC',
    );
  }
  private replaceActive(previous: string) {
    if (this.get('activeSessionId') !== previous) return;
    const r = this.one(
      'SELECT id FROM sessions WHERE id NOT IN (SELECT session_id FROM archived_sessions) ORDER BY created_at DESC,id LIMIT 1',
    );
    if (r) this.set('activeSessionId', r.id);
    else this.beginDraft();
  }
  archive(session: string, archived: boolean) {
    id(session);
    assert(this.one('SELECT id FROM sessions WHERE id=?', session), 'Conversation does not exist');
    const title = this.document(session)?.title || '';
    this.transaction(() => {
      if (archived) {
        this.run(
          'INSERT INTO archived_sessions VALUES(?,?,?) ON CONFLICT(session_id) DO NOTHING',
          session,
          title,
          Date.now(),
        );
        this.replaceActive(session);
      } else {
        this.run('DELETE FROM archived_sessions WHERE session_id=?', session);
        this.set('activeSessionId', session);
      }
    });
  }
  deleteSession(session: string, assetPath: (assetId: string) => string) {
    id(session);
    assert(this.exists(session), 'Conversation does not exist');
    const paths = this.all('SELECT id,path FROM assets WHERE session_id=?', session)
      .filter((r) => existsSync(r.path))
      .map((r) => assetPath(r.id));
    for (const extension of ['jsonl', 'json']) {
      const transcript = join(this.dataDir, 'sessions', `${session}.${extension}`);
      if (existsSync(transcript)) paths.push(inside(join(this.dataDir, 'sessions'), transcript));
    }
    const moves: [string, string][] = [];
    try {
      for (const path of paths) {
        const dest = join(dirname(path), `.deleted-${uuid()}`);
        renameSync(path, dest);
        moves.push([path, dest]);
      }
      this.transaction(() => {
        for (const table of ['assets', 'runs'])
          this.run(`DELETE FROM ${table} WHERE session_id=?`, session);
        for (const table of ['sessions', 'conversation_drafts'])
          this.run(`DELETE FROM ${table} WHERE id=?`, session);
        this.run('DELETE FROM settings WHERE key=?', `workspace:${session}`);
        this.run('DELETE FROM office_versions WHERE owner=?', session);
        this.run('DELETE FROM settings WHERE key=?', 'office-note:' + session);
        this.run('DELETE FROM settings WHERE key GLOB ?', 'office-feedback:' + session + ':*');
        this.replaceActive(session);
      });
    } catch (e) {
      for (const [path, dest] of moves.reverse()) renameSync(dest, path);
      throw e;
    }
    for (const [, dest] of moves)
      try {
        unlinkSync(dest);
      } catch {
        /* A staged file can be reclaimed later. */
      }
  }
  reminders(): Reminder[] {
    return this.all(
      `SELECT ${reminderColumns} FROM reminders ORDER BY CASE status WHEN 'due' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,due_at LIMIT 300`,
    ) as Reminder[];
  }
  createReminder(title: string, dueAt: number, operation: string, now = Date.now()): Reminder {
    title = text(title, 200, 'Reminder title');
    text(operation, 200, 'Operation ID');
    const prior = this.one(
      `SELECT ${reminderColumns} FROM reminders WHERE operation_id=?`,
      operation,
    );
    if (prior) return prior as Reminder;
    assert(
      Number.isSafeInteger(dueAt) && dueAt > now && dueAt <= now + 10 * 366 * 86400000,
      'Reminder time must be in the future and within ten years',
    );
    const r: Reminder = {
      id: uuid(),
      title,
      dueAt,
      status: 'pending',
      revision: 1,
      createdAt: now,
    };
    this.run(
      "INSERT INTO reminders VALUES(?,?,?,?,'pending',1,?)",
      r.id,
      operation,
      title,
      dueAt,
      now,
    );
    return r;
  }
  updateReminder(reminder: string, revision: number, action: string, now = Date.now()) {
    id(reminder);
    assert(['complete', 'cancel', 'snooze'].includes(action), 'Unknown reminder action');
    const status =
      action === 'complete' ? 'completed' : action === 'cancel' ? 'cancelled' : 'pending';
    const result =
      action === 'snooze'
        ? this.run(
            "UPDATE reminders SET status=?,due_at=?,revision=revision+1 WHERE id=? AND revision=? AND status IN ('pending','due')",
            status,
            now + 600000,
            reminder,
            revision,
          )
        : this.run(
            "UPDATE reminders SET status=?,revision=revision+1 WHERE id=? AND revision=? AND status IN ('pending','due')",
            status,
            reminder,
            revision,
          );
    assert(result.changes > 0, 'Reminder changed or no longer exists; refresh and try again');
  }
  claimDue(now = Date.now()): Reminder[] {
    return this.transaction(() => {
      const due = this.all(
        `SELECT ${reminderColumns} FROM reminders WHERE status='pending' AND due_at<=? ORDER BY due_at LIMIT 100`,
        now,
      );
      const delivered: Reminder[] = [];
      for (const r of due) {
        const claim = this.run(
          'INSERT OR IGNORE INTO reminder_occurrences VALUES(?,?,?)',
          r.id,
          r.revision,
          now,
        );
        this.run("UPDATE reminders SET status='due' WHERE id=? AND revision=?", r.id, r.revision);
        if (claim.changes) delivered.push({ ...r, status: 'due' } as Reminder);
      }
      return delivered;
    });
  }
}
function contextUsage(d: Row | null, p: ProviderSettings): ContextUsage | null {
  if (d?.contextUsage) return d.contextUsage;
  for (const m of [...(d?.agentMessages ?? [])].reverse()) {
    if (m.role !== 'assistant' || ['error', 'aborted'].includes(m.stopReason)) continue;
    if (d?.contextCheckpoint?.createdAt >= m.timestamp) return null;
    if (!['openai-completions', 'openai-responses'].includes(m.api) || !m.usage?.input) continue;
    const u = m.usage,
      input = u.input + (u.cacheRead || 0) + (u.cacheWrite || 0);
    return {
      modelId: m.model,
      api: m.api,
      contextWindow: p.contextWindow ?? 131072,
      maxOutputTokens: p.maxTokens ?? 8192,
      usedTokens: input + u.output,
      source: 'provider',
      revision: 0,
      updatedAt: m.timestamp,
      canCompact: d!.agentMessages.length > 1,
      lastResponse: {
        inputTokens: input,
        outputTokens: u.output,
        cacheReadTokens: u.cacheRead || null,
        reasoningTokens: u.reasoning || null,
      },
    };
  }
  return null;
}
