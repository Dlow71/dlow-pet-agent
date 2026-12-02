import { mkdirSync } from 'node:fs';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve, join, delimiter } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ModelProxy, runtimeModelInput } from '../../apps/desktop/electron/model-proxy.ts';

export class RuntimeClient {
  readonly process: ChildProcessWithoutNullStreams;
  readonly events: Record<string, any>[] = [];
  readonly tools: Record<string, any>[] = [];
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private observers = new Set<() => void>();
  private closed = false;
  private modelProxy = new ModelProxy();
  readonly writes: unknown[] = [];
  diagnostic = '';

  constructor(
    readonly directory: string,
    resources = resolve('apps/desktop/resources'),
    toolResult?: (message: any) => unknown,
  ) {
    mkdirSync(resolve(directory, 'sessions'), { recursive: true });
    mkdirSync(resolve(directory, 'pi-agent'), { recursive: true });
    this.process = spawn(
      resolve(resources, process.platform === 'win32' ? 'node.exe' : 'node'),
      [resolve(resources, 'runtime.mjs'), directory],
      { stdio: 'pipe', env: {
        ...Object.fromEntries(['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'ProgramFiles', 'ProgramFiles(x86)'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : [])),
        PATH: [join(resources, 'code-tools'), resources, process.env.PATH ?? ''].join(delimiter),
        DLOW_PET_RESOURCE_DIR: resources, PI_OFFLINE: '1',
      } },
    );
    let diagnostic = '';
    this.process.stderr.on('data', (chunk) => {
      diagnostic = (diagnostic + chunk.toString()).slice(-4000);
      this.diagnostic = diagnostic;
    });
    this.process.once('exit', (code) => {
      for (const pending of this.pending.values())
        pending.reject(new Error(`Fixture runtime exited (${code}): ${diagnostic}`));
      this.pending.clear();
    });
    this.process.once('close', () => { this.closed = true; });
    let buffer = '';
    this.process.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      while (buffer.includes('\n')) {
        const end = buffer.indexOf('\n');
        const message = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (message.kind === 'response') {
          const pending = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.ok) pending?.resolve(message.result);
          else pending?.reject(new Error(message.error));
        }
        if (message.kind === 'event') this.events.push(message.event);
        if (message.kind === 'tool') {
          this.tools.push(message);
          void Promise.resolve()
            .then(() =>
              toolResult
                ? toolResult(message)
                : {
                    id: 'fixture-reminder',
                    title: message.args.title,
                    dueAt: 1900000000000,
                    status: 'pending',
                  },
            )
            .then(
              (result) => this.write({ kind: 'tool-result', id: message.id, ok: true, result }),
              (error) =>
                this.write({
                  kind: 'tool-result',
                  id: message.id,
                  ok: false,
                  error: String(error.message),
                }),
            );
        }
        for (const notify of this.observers) notify();
      }
    });
  }

  write(value: unknown): void {
    this.writes.push(value);
    this.process.stdin.write(`${JSON.stringify(value)}\n`);
  }

  async request(method: string, params: any = {}): Promise<any> {
    // The fixture emulates the Host boundary. Credentials never cross the actual stdin pipe.
    if (['submit', 'side_chat_submit'].includes(method) && params.hostCredential) {
      const { hostCredential, baseUrl, ...input } = params;
      const proxy = await this.modelProxy.register({ baseUrl, apiKey: hostCredential, api: params.provider?.api });
      params = runtimeModelInput({ ...input, provider: { ...input.provider, baseUrl }, ...proxy }, hostCredential);
    }
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }

  until(predicate: () => boolean, timeoutMs = 10000): Promise<void> {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.observers.delete(check);
        reject(new Error('Expected runtime event was not received'));
      }, timeoutMs);
      const check = () => {
        if (predicate()) {
          clearTimeout(timer);
          this.observers.delete(check);
          resolve();
        }
      };
      this.observers.add(check);
    });
  }

  async close(): Promise<void> {
    this.modelProxy.close();
    if (this.closed) return;
    await new Promise<void>((resolve) => {
      this.process.once('close', () => resolve());
      this.process.kill();
    });
  }
}

/** Await pipe I/O before entering Bun's matcher; toThrow can block Windows pipes. */
export async function requestFailure(promise: Promise<unknown>): Promise<string> {
  try { await promise; } catch (error) { return (error as Error).message; }
  throw new Error('Expected the runtime request to fail');
}
