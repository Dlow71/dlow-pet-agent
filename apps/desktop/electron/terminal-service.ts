import * as pty from 'node-pty';
import { createInterface } from 'node:readline';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, id } from './util';
import { workerEnvironment } from './runtime';
const resources = dirname(fileURLToPath(import.meta.url));
const terminals = new Map<string, { process: pty.IPty; owner: number }>();
const send = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n');
const emit = (owner: number, event: any) =>
  send({
    kind: 'event',
    event: {
      protocolVersion: 1,
      runtimeInstanceId: 'terminal-service',
      sequence: 0,
      timestamp: new Date().toISOString(),
      type: 'terminal.event',
      payload: { owner, ...event },
    },
  });
function dimensions(cols: number, rows: number) {
  assert(
    Number.isInteger(cols) &&
      cols >= 2 &&
      cols <= 1000 &&
      Number.isInteger(rows) &&
      rows >= 2 &&
      rows <= 500,
    'Invalid terminal dimensions',
  );
}
function action(name: string, a: any) {
  const terminalId = id(a.id);
  const owner = a.owner;
  if (name === 'terminal_open') {
    dimensions(a.cols, a.rows);
    assert(
      terminals.size < 8 && !terminals.has(terminalId),
      'Terminal limit reached or duplicate ID',
    );
    const file =
      process.platform === 'win32'
        ? join(
            process.env.SystemRoot ?? 'C:\\Windows',
            'System32/WindowsPowerShell/v1.0/powershell.exe',
          )
        : process.env.SHELL || '/bin/zsh';
    const child = pty.spawn(
      file,
      process.platform === 'win32' ? ['-NoLogo', '-NoProfile'] : ['-l'],
      {
        name: 'xterm-256color',
        cols: a.cols,
        rows: a.rows,
        cwd: a.cwd,
        env: workerEnvironment(resources) as Record<string, string>,
        useConpty: process.platform === 'win32',
      },
    );
    terminals.set(terminalId, { process: child, owner });
    child.onData((data) =>
      emit(owner, { id: terminalId, type: 'output', data: [...Buffer.from(data, 'utf8')] }),
    );
    child.onExit(({ exitCode }) => {
      terminals.delete(terminalId);
      emit(owner, { id: terminalId, type: 'exited', success: exitCode === 0 });
    });
    return terminalId;
  }
  const terminal = terminals.get(terminalId);
  assert(terminal && terminal.owner === owner, 'Terminal is closed or belongs to another window');
  if (name === 'terminal_write') {
    assert(typeof a.data === 'string' && a.data.length <= 65536, 'Terminal input exceeds limit');
    terminal.process.write(a.data);
  } else if (name === 'terminal_resize') {
    dimensions(a.cols, a.rows);
    terminal.process.resize(a.cols, a.rows);
  } else if (name === 'terminal_close') {
    terminals.delete(terminalId);
    terminal.process.kill();
  } else throw new Error('Unknown terminal action');
  return null;
}
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  let request: any;
  try {
    assert(line.length <= 100000, 'Terminal request exceeds limit');
    request = JSON.parse(line);
    const result = action(request.method, request.params);
    send({ kind: 'response', id: request.id, ok: true, result });
  } catch (e) {
    send({
      kind: 'response',
      id: request?.id,
      ok: false,
      error: e instanceof Error ? e.message : 'Terminal operation failed',
    });
  }
});
lines.on('close', () => {
  for (const t of terminals.values())
    try {
      t.process.kill();
    } catch {}
  process.exit(0);
});
send({ kind: 'ready', protocolVersion: 1 });
