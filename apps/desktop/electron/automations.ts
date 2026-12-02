import type { Automation, AutomationRun } from '../../../packages/contracts/src/index';
import type { Store } from './store';
import { assert, id, text, uuid } from './util';

const columns = 'id,name,kind,prompt,schedule_type AS scheduleType,run_at_ms AS runAtMs,daily_time AS dailyTime,timezone,workspace_id AS workspaceId,enabled,allow_commands AS allowCommands,next_run_at AS nextRunAt,last_run_at AS lastRunAt,last_status AS lastStatus,last_session_id AS lastSessionId,last_error AS lastError,created_at AS createdAt';
export function nextDaily(now: number, time: string, timezone: string) {
  assert(/^([01]\d|2[0-3]):[0-5]\d$/.test(time), 'Use HH:MM for daily time');
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const parts = (ms: number) => { const p = Object.fromEntries(format.formatToParts(ms).map(v => [v.type, v.value])); return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }; };
  const current = parts(now);
  // Search UTC instants, letting Intl handle DST. Skip repeated same-day times after execution.
  for (let ms = Math.floor(now / 60000) * 60000 + 60000; ms <= now + 3 * 86400000; ms += 60000) {
    const p = parts(ms); if (p.time === time && (p.date !== current.date || current.time < time)) return ms;
  }
  throw Error('Cannot schedule daily time in this timezone');
}

/** Claim before execute: at most one catch-up per task, independent of missed days. */
export class Automations {
  readonly dueAutomations = new Map<string, Automation>();
  private draining = false;
  private stopped = false;
  constructor(readonly store: Store, private busy: () => boolean, private execute: (a: Automation) => Promise<void>, private changed: () => void) {}
  list(): Automation[] { return this.store.all(`SELECT ${columns} FROM automations ORDER BY created_at DESC`).map(r => ({ ...r, enabled: !!r.enabled, allowCommands: !!r.allowCommands }) as Automation); }
  runs(): AutomationRun[] { return this.store.all('SELECT id,automation_id AS automationId,session_id AS sessionId,status,summary,staged_skills_count AS stagedSkillsCount,started_at AS startedAt,finished_at AS finishedAt,error FROM automation_runs ORDER BY started_at DESC LIMIT 100') as AutomationRun[]; }
  save(a: any, now = Date.now()) {
    const name = text(a.name, 200, 'Automation name'), prompt = text(a.prompt, 16000, 'Automation prompt');
    assert(['nightly_learn', 'custom'].includes(a.kind) && ['once', 'daily'].includes(a.scheduleType), 'Invalid automation type');
    const timezone = text(a.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, 100, 'Timezone');
    new Intl.DateTimeFormat('en', { timeZone: timezone }).format();
    if (a.workspaceId) assert(this.store.workspaces().some(w => w.id === id(a.workspaceId)), 'Workspace does not exist');
    const next = a.scheduleType === 'daily' ? nextDaily(now, String(a.dailyTime), timezone) : Number(a.runAtMs);
    assert(Number.isSafeInteger(next) && next > now && next <= now + 10 * 366 * 86400000, 'Automation time must be within the next ten years');
    assert(this.list().length < 100, 'At most 100 automations');
    const aid = uuid();
    this.store.run('INSERT INTO automations(id,name,kind,prompt,schedule_type,run_at_ms,daily_time,timezone,workspace_id,enabled,allow_commands,next_run_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,1,?,?,?)', aid, name, a.kind, prompt, a.scheduleType, a.scheduleType === 'once' ? next : null, a.scheduleType === 'daily' ? a.dailyTime : null, timezone, a.workspaceId ?? null, Number(a.allowCommands === true), next, now);
    this.changed(); return this.list().find(a => a.id === aid)!;
  }
  change(aid: string, action: string, enabled?: boolean) {
    const a = this.list().find(a => a.id === id(aid)); assert(a, 'Automation does not exist');
    this.dueAutomations.delete(aid);
    if (action === 'delete') this.store.run('DELETE FROM automations WHERE id=?', aid);
    else { assert(action === 'toggle', 'Invalid automation action'); const next = enabled ? a.scheduleType === 'daily' ? nextDaily(Date.now(), a.dailyTime!, a.timezone) : a.runAtMs : a.nextRunAt;
      assert(!enabled || next! > Date.now(), 'Choose a future time for a one-time automation'); this.store.run('UPDATE automations SET enabled=?,next_run_at=? WHERE id=?', Number(enabled === true), next, aid); }
    this.changed();
  }
  runNow(aid: string) {
    const a = this.list().find(a => a.id === id(aid)); assert(a, 'Automation does not exist');
    assert(!this.dueAutomations.has(aid) && a.lastStatus !== 'running', 'Automation already queued or running');
    this.dueAutomations.set(aid, a); this.changed(); void this.drain(); return { queued: true };
  }
  tick(now = Date.now()) {
    if (this.stopped) return;
    const queued = this.dueAutomations.size;
    this.store.transaction(() => {
      for (const a of this.list().filter(a => a.enabled && a.nextRunAt! <= now)) {
        const next = a.scheduleType === 'daily' ? nextDaily(now, a.dailyTime!, a.timezone) : null;
        this.store.run('UPDATE automations SET next_run_at=?,enabled=? WHERE id=?', next, Number(a.scheduleType === 'daily'), a.id);
        if (!this.dueAutomations.has(a.id) && a.lastStatus !== 'running') this.dueAutomations.set(a.id, a);
      }
    });
    if (queued !== this.dueAutomations.size) this.changed();
    void this.drain();
  }
  async drain() {
    if (this.draining || this.stopped || this.busy()) return;
    this.draining = true;
    try { while (!this.stopped && !this.busy() && this.dueAutomations.size) {
      const [aid, a] = this.dueAutomations.entries().next().value!;
      this.dueAutomations.delete(aid);
      try { await this.execute(a); } catch { /* Host records failures; never create an unhandled scheduler rejection. */ }
      this.changed();
    } } finally { this.draining = false; }
  }
  stop() { this.stopped = true; this.dueAutomations.clear(); }
}

export function boundedText(value: string, bytes: number) { return Buffer.from(value).subarray(0, bytes).toString('utf8').replace(/\uFFFD$/, ''); }
export function redactDigest(value: string) {
  return value.replace(/data:[^\s]+;base64,[A-Za-z0-9+/=]+/g, '[binary removed]')
    .replace(/\b(?:sk|pk|ghp|gho|github_pat)[-_][A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/((?:api[_-]?key|access[_-]?token|password|secret|authorization|cookie)\s*["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s"',;}]+/gi, '$1[redacted]')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]');
}
export async function todayDigest(store: Store, redact: (text: string) => Promise<string>, now = Date.now()) {
  const summaries: string[] = [];
  for (const row of store.all('SELECT id,title FROM sessions WHERE id NOT IN (SELECT session_id FROM archived_sessions) AND id NOT IN (SELECT session_id FROM automation_sessions) ORDER BY created_at DESC')) {
    const d = store.document(row.id); if (!d || Number(d.updatedAt ?? d.createdAt) < now - 86400000) continue;
    const messages = (d.messages ?? []).filter((m: any) => Number(m.createdAt) >= now - 86400000);
    const user = messages.filter((m: any) => m.role === 'user').map((m: any) => boundedText(String(m.text), 1500));
    const answer = messages.filter((m: any) => m.role === 'assistant').at(-1)?.text ?? '';
    const failures = messages.filter((m: any) => m.role === 'tool' && m.tool?.status === 'failed').map((m: any) => ({ tool: m.tool.name, failure: boundedText(String(m.text), 500) }));
    summaries.push(JSON.stringify({ title: boundedText(String(d.title ?? row.title), 200), requestsAndCorrections: user.slice(-12), finalResult: boundedText(String(answer), 2000), toolFailures: failures.slice(-8) }));
    if (Buffer.byteLength(summaries.join('\n')) > 32768) break;
  }
  return boundedText(redactDigest(await redact(summaries.join('\n'))), 24576);
}
