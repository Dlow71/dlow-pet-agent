import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join, delimiter } from 'node:path';
import { existsSync } from 'node:fs';
import type { DomainEvent, RuntimeStatus, ExtensionUiRequestMessage, ExtensionUiResponseMessage } from '../../../packages/contracts/src/index';
import { assert, errorText, privateDir, uuid } from './util';
import { ownProcessTree, unixOwnedGroup, unixProcessIdentity } from './process-tree';

export function workerEnvironment(resourceDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_NO_WARNINGS: '1' };
  const allowed = [
    'HOME',
    'USER',
    'LOGNAME',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'APPDATA',
    'LOCALAPPDATA',
    'TEMP',
    'TMP',
    'COMSPEC',
    'SystemRoot',
    'SYSTEMROOT',
    'WINDIR',
    'PATHEXT',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramW6432',
    'SHELL',
  ];
  for (const key of allowed) if (process.env[key]) env[key] = process.env[key];
  env.PATH = [join(resourceDir, 'code-tools'), resourceDir, process.env.PATH ?? ''].join(delimiter);
  env.DLOW_PET_RESOURCE_DIR = resourceDir;
  env.PI_OFFLINE = '1';
  return env;
}
type Pending = {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
export class Worker {
  child?: ChildProcessWithoutNullStreams;
  status: RuntimeStatus = { state: 'stopped' };
  private starting?: Promise<void>;
  private pending = new Map<string, Pending>();
  private generation = 0;
  private tree?: { close(): void };
  private registered = new Map<number, string>();
  lastActivity = Date.now();
  onEvent: (event: DomainEvent) => void = () => {};
  onExtensionUi: (request: ExtensionUiRequestMessage) => void = () => {};
  resolveExtensionUi(response: ExtensionUiResponseMessage) { this.write(response); }
  onTool: (request: any) => Promise<unknown> = async () => {
    throw new Error('Tool unavailable');
  };
  onExit: () => void = () => {};
  onChange: () => void = () => {};
  constructor(
    readonly resources: string,
    readonly cwd: string,
    readonly script = 'runtime.mjs',
    readonly readyProtocol = true,
  ) {}
  async ensure() {
    if (this.starting) return this.starting;
    if (this.child && ['ready', 'busy'].includes(this.status.state)) return;
    this.starting = this.start();
    try {
      await this.starting;
    } finally {
      this.starting = undefined;
    }
  }
  private start(): Promise<void> {
    const node = join(this.resources, process.platform === 'win32' ? 'node.exe' : 'node');
    assert(
      existsSync(node) && existsSync(join(this.resources, this.script)),
      'Bundled runtime is missing. Reinstall the complete application.',
    );
    privateDir(this.cwd);
    const generation = ++this.generation;
    const child = spawn(node, [join(this.resources, this.script), this.cwd], {
      cwd: this.cwd,
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: workerEnvironment(this.resources),
      stdio: 'pipe',
    });
    // spawn can fail before a PID exists. Keep its asynchronous error handled
    // even when ownership validation below rejects the startup synchronously.
    child.on('error', () => {});
    try {
      assert(child.pid, 'Cannot start private worker');
      this.tree = ownProcessTree(child.pid);
    } catch (e) {
      child.kill();
      throw e;
    }
    this.child = child;
    this.status = { state: 'starting', pid: child.pid };
    this.onChange();
    child.stderr.resume(); // Never forward potentially sensitive dependency diagnostics to UI/logs.
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let buffer = '';
      const timer = setTimeout(() => {
        fail('Runtime startup timed out');
        this.stop();
      }, 20000);
      const fail = (message: string) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(message));
        }
      };
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        if (generation !== this.generation) return;
        buffer += chunk;
        if (buffer.length > 32 * 1024 * 1024) {
          fail('Runtime protocol limit exceeded');
          this.stop();
          return;
        }
        let n: number;
        while ((n = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, n);
          buffer = buffer.slice(n + 1);
          if (!line.trim()) continue;
          let message: any;
          try {
            message = JSON.parse(line);
          } catch {
            fail('Invalid runtime protocol');
            this.stop();
            return;
          }
          this.lastActivity = Date.now();
          if (message.kind === 'ready') {
            if (this.readyProtocol && message.protocolVersion !== 1) {
              fail('Incompatible runtime protocol');
              this.stop();
              return;
            }
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              this.status = { state: 'ready', pid: child.pid };
              resolve();
              this.onChange();
            }
          } else if (message.kind === 'response') {
            const p = this.pending.get(message.id);
            if (p) {
              clearTimeout(p.timer);
              this.pending.delete(message.id);
              message.ok
                ? p.resolve(message.result)
                : p.reject(
                    new Error(String(message.error ?? 'Runtime request failed').slice(0, 6000)),
                  );
            }
          } else if (message.kind === 'extension_ui_request') this.onExtensionUi(message);
          else if (message.kind === 'event' && message.event?.protocolVersion === 1)
            this.onEvent(message.event);
          else if (message.kind === 'process' && Number.isInteger(message.pid)) {
            try {
              this.registerProcess(message.pid);
            } catch {
              this.stop();
              return;
            }
          } else if (message.kind === 'tool')
            void this.onTool(message).then(
              (result) => {
                if (generation === this.generation)
                  this.write({ kind: 'tool-result', id: message.id, ok: true, result });
              },
              (e) => {
                if (generation === this.generation)
                  this.write({
                    kind: 'tool-result',
                    id: message.id,
                    ok: false,
                    error: errorText(e),
                  });
              },
            );
        }
      });
      child.on('error', () => {
        fail('Cannot start the bundled runtime');
      });
      child.on('close', () => {
        fail('Runtime exited before startup');
        if (generation !== this.generation) return;
        this.child = undefined;
        this.status = { state: 'stopped' };
        this.failPending('Runtime stopped');
        this.onExit();
        this.onChange();
        this.tree?.close();
        this.tree = undefined;
        this.cleanRegistered();
      });
    });
  }
  private write(value: unknown) {
    this.child?.stdin.write(JSON.stringify(value) + '\n', (e) => {
      if (e) this.stop();
    });
  }
  async request(method: string, params: unknown = {}, timeout = 60000): Promise<any> {
    await this.ensure();
    const requestId = uuid();
    this.lastActivity = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('Runtime request timed out; observe task state before retrying'));
        this.stop();
      }, timeout);
      this.pending.set(requestId, { resolve, reject, timer });
      this.write({ id: requestId, method, params });
    });
  }
  private failPending(message: string) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(message));
    }
    this.pending.clear();
  }
  registerProcess(pid: number) {
    assert(this.child?.pid && Number.isInteger(pid) && pid > 1, 'Invalid private worker process');
    if (process.platform === 'win32') return;
    const identity = unixOwnedGroup(pid, this.child.pid);
    assert(identity, 'Process is not an owned private worker group');
    this.registered.set(pid, identity);
  }
  private cleanRegistered() {
    for (const [pid, start] of this.registered)
      if (unixProcessIdentity(pid) === start) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {}
      }
    this.registered.clear();
  }
  stop() {
    ++this.generation;
    const child = this.child;
    this.child = undefined;
    this.status = { state: 'stopped' };
    this.failPending('Runtime stopped');
    this.tree?.close();
    this.tree = undefined;
    this.cleanRegistered();
    if (child) child.kill('SIGKILL');
    this.onExit();
    this.onChange();
  }
}
