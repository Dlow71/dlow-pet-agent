import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export class RuntimeClient {
  readonly process: ChildProcessWithoutNullStreams;
  readonly events: Record<string, any>[] = [];
  readonly tools: Record<string, any>[] = [];
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private observers = new Set<() => void>();

  constructor(
    readonly directory: string,
    resources = resolve('apps/desktop/src-tauri/resources'),
    toolResult?: (message: any) => unknown,
  ) {
    this.process = spawn(
      resolve(resources, process.platform === 'win32' ? 'node.exe' : 'node'),
      [resolve(resources, 'runtime.mjs'), directory],
      { stdio: 'pipe', env: { DLOW_PET_RESOURCE_DIR: resources } },
    );
    let diagnostic = '';
    this.process.stderr.on('data', (chunk) => {
      diagnostic = (diagnostic + chunk.toString()).slice(-4000);
    });
    this.process.once('exit', (code) => {
      for (const pending of this.pending.values())
        pending.reject(new Error(`Fixture runtime exited (${code}): ${diagnostic}`));
      this.pending.clear();
    });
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
    this.process.stdin.write(`${JSON.stringify(value)}\n`);
  }

  request(method: string, params: unknown = {}): Promise<any> {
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

  close(): void {
    this.process.kill();
  }
}
