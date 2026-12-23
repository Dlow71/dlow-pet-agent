import { SessionManager } from '@earendil-works/pi-coding-agent';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatMessage } from '@dlow-pet/contracts';
import { projectSessionJsonl, type SessionProgress } from '../../contracts/src/session-projection';

export function sessionFile(dataDir: string, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid session ID');
  return join(dataDir, 'sessions', `${id}.jsonl`);
}

export function readSession(dataDir: string, id: string): Record<string, any> {
  const file = sessionFile(dataDir, id);
  if (existsSync(file)) return projectSessionJsonl(readFileSync(file, 'utf8'));
  const legacy = file.slice(0, -1);
  if (existsSync(legacy)) {
    const document = JSON.parse(readFileSync(legacy, 'utf8'));
    if (document.version !== 1) throw new Error('This conversation requires a newer application; its original file has been preserved.');
    return document;
  }
  return { version: 1, id, title: '', createdAt: Date.now(), updatedAt: Date.now(), messages: [], agentMessages: [], requests: {}, operations: {} };
}

export function openSession(dataDir: string, id: string, cwd: string) {
  const file = sessionFile(dataDir, id);
  mkdirSync(join(dataDir, 'sessions'), { recursive: true, mode: 0o700 });
  if (!existsSync(file)) {
    // Legacy files remain untouched. On continuation only, import their safe context once.
    const legacy = readSession(dataDir, id);
    writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id, cwd, timestamp: new Date(legacy.createdAt).toISOString() }) + '\n', { flag: 'wx', mode: 0o600 });
    const manager = SessionManager.open(file, join(dataDir, 'sessions'), cwd);
    for (const message of legacy.agentMessages ?? []) if (message.role !== 'system') manager.appendMessage(message);
    const { agentMessages, ...metadata } = legacy;
    manager.appendCustomEntry('dlow:state', metadata);
    return manager;
  }
  return SessionManager.open(file, join(dataDir, 'sessions'), cwd);
}

// Pi retains references to custom entry data. Serialize a detached, redacted copy
// so later mutations cannot change a previous checkpoint or its fork.
function snapshot(value: unknown, token: string) {
  return JSON.parse(JSON.stringify(value, (_key, field) =>
    typeof field === 'string' && token ? field.replaceAll(token, '[redacted]') : field));
}

export function persistSession(manager: SessionManager, document: Record<string, any>, token = '') {
  document.updatedAt = Date.now();
  const { agentMessages, ...metadata } = document;
  manager.appendCustomEntry('dlow:state', snapshot(metadata, token));
}

export function persistProgress(manager: SessionManager, document: Record<string, any>, token: string, changed?: ChatMessage) {
  document.updatedAt = Date.now();
  const { agentMessages, messages, ...metadata } = document;
  const progress: SessionProgress = { metadata, length: messages.length };
  if (changed) {
    const index = messages.lastIndexOf(changed);
    if (index < 0) throw new Error('Message is missing from this conversation');
    progress.row = { index, message: changed };
  }
  manager.appendCustomEntry('dlow:progress', snapshot(progress, token));
}

export function forkSession(dataDir: string, manager: SessionManager, entryId: string, newSessionId: string) {
  if (!manager.getEntry(entryId)) throw new Error('Session entry does not exist');
  const path = sessionFile(dataDir, newSessionId);
  const header = { ...manager.getHeader(), id: newSessionId, timestamp: new Date().toISOString(), parentSession: manager.getSessionFile() };
  writeFileSync(path, [header, ...manager.getBranch(entryId)].map(entry => JSON.stringify(entry)).join('\n') + '\n', { flag: 'wx', mode: 0o600 });
  const fork = SessionManager.open(path, join(dataDir, 'sessions'), manager.getCwd());
  const document = readSession(dataDir, newSessionId);
  document.id = newSessionId; document.requests = {}; document.operations = {};
  persistSession(fork, document);
  return fork;
}
