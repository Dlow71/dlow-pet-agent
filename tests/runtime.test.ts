import { afterEach, expect, test } from 'bun:test';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, copyFileSync, constants, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

/** These fixtures emulate the provider protocol; production has no canned responses. */
class RuntimeClient {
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
          this.write({
            kind: 'tool-result',
            id: message.id,
            ok: true,
            result: toolResult
              ? toolResult(message)
              : {
                  id: 'fixture-reminder',
                  title: message.args.title,
                  dueAt: 1900000000000,
                  status: 'pending',
                },
          });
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

  until(predicate: () => boolean): Promise<void> {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.observers.delete(check);
        reject(new Error('Expected runtime event was not received'));
      }, 10_000);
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

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

test('compiled runtime loads Office tools on demand and creates an editable file using only bundled Node and JavaScript', async () => {
  const portable = mkdtempSync(join(tmpdir(), 'dlow-portable-'));
  const data = mkdtempSync(join(tmpdir(), 'dlow-portable-data-'));
  const resources = resolve('apps/desktop/src-tauri/resources');
  copyFileSync(
    join(resources, process.platform === 'win32' ? 'node.exe' : 'node'),
    join(portable, process.platform === 'win32' ? 'node.exe' : 'node'),
    constants.COPYFILE_FICLONE,
  );
  copyFileSync(join(resources, 'runtime.mjs'), join(portable, 'runtime.mjs'));
  const output = join(data, 'report.docx');
  let writes = 0;
  const runtime = new RuntimeClient(data, portable, (message) => {
    if (message.name === 'check_capability') return { allowed: true };
    if (message.name === 'create_artifact') {
      writes++;
      writeFileSync(output, Buffer.from(message.args.dataBase64, 'base64'));
      return { id: 'fixture-output', name: message.args.name, kind: 'artifact' };
    }
    throw new Error('Unexpected host tool');
  });
  cleanups.push(() => {
    runtime.close();
    rmSync(portable, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  });
  let calls = 0;
  const baseUrl = await provider((body, response) => {
    calls++;
    const names = body.tools.map((tool: any) => tool.function.name);
    if (!names.includes('create_office')) {
      chunk(response, {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'load-office',
            type: 'function',
            function: { name: 'load_capability', arguments: '{"capability":"office"}' },
          },
        ],
      });
      chunk(response, {}, 'tool_calls');
      finish(response);
    } else if (
      !body.messages.some(
        (message: any) =>
          message.role === 'tool' && String(message.content).includes('fixture-output'),
      )
    ) {
      chunk(response, {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'create-office',
            type: 'function',
            function: {
              name: 'create_office',
              arguments: JSON.stringify({
                format: 'docx',
                outputName: 'report.docx',
                title: 'Portable report',
                paragraphs: ['Created without Python or Office.'],
              }),
            },
          },
        ],
      });
      chunk(response, {}, 'tool_calls');
      finish(response);
    } else {
      chunk(response, { role: 'assistant', content: 'Created the real document.' });
      chunk(response, {}, 'stop');
      finish(response);
    }
  });
  const params = {
    sessionId: randomUUID(),
    requestId: randomUUID(),
    message: 'Create a Word report',
    apiKey: 'fixture-key',
    baseUrl,
    model: 'fixture-model',
    capabilities: { office: true, browser: false },
  };
  await runtime.request('submit', params);
  await runtime.until(() =>
    runtime.events.some((event) => event.type === 'run.completed' || event.type === 'run.failed'),
  );
  expect(runtime.events.filter((event) => event.type === 'run.failed')).toEqual([]);
  expect(calls).toBe(3);
  expect(writes).toBe(1);
  const { readOffice } = await import('../packages/capabilities/src/office');
  expect(JSON.stringify(await readOffice(readFileSync(output)))).toContain(
    'Created without Python or Office.',
  );
  await runtime.request('submit', params);
  expect(writes).toBe(1);
});

function client(): RuntimeClient {
  const directory = mkdtempSync(join(tmpdir(), 'dlow-runtime-test-'));
  const runtime = new RuntimeClient(directory);
  cleanups.push(() => {
    runtime.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return runtime;
}

async function provider(handle: (body: any, response: ServerResponse) => void): Promise<string> {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    handle(JSON.parse(body), response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
}

function chunk(response: ServerResponse, delta: unknown, finish: string | null = null): void {
  response.write(
    `data: ${JSON.stringify({
      id: 'fixture-completion',
      object: 'chat.completion.chunk',
      created: 1700000000,
      model: 'fixture-model',
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`,
  );
}

function finish(response: ServerResponse): void {
  response.end('data: [DONE]\n\n');
}

test('real Pi loop streams, invokes the host bridge, commits history and deduplicates a retried turn', async () => {
  let calls = 0;
  const baseUrl = await provider((body, response) => {
    calls++;
    if (body.messages.some((message: any) => message.role === 'tool')) {
      chunk(response, { role: 'assistant', content: 'The reminder was saved.' });
      chunk(response, {}, 'stop');
      finish(response);
    } else {
      expect(body.tools.map((tool: any) => tool.function.name).sort()).toEqual([
        'create_reminder',
        'list_reminders',
      ]);
      chunk(response, {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'fixture-call',
            type: 'function',
            function: {
              name: 'create_reminder',
              arguments: '{"title":"Test break","delay_seconds":60}',
            },
          },
        ],
      });
      chunk(response, {}, 'tool_calls');
      finish(response);
    }
  });
  const runtime = client();
  const sessionId = randomUUID();
  const requestId = randomUUID();
  const params = {
    sessionId,
    requestId,
    message: 'Remind me to take a break',
    apiKey: 'fixture-secret-key',
    baseUrl,
    model: 'fixture-model',
  };
  expect((await runtime.request('ping')).protocolVersion).toBe(1);
  expect((await runtime.request('submit', params)).status).toBe('running');
  await runtime.until(() => runtime.events.some((event) => event.type === 'run.completed'));
  expect(calls).toBe(2);
  expect(runtime.tools).toHaveLength(1);
  expect(runtime.tools[0].operationId).toMatch(/^[0-9a-f-]{36}$/);
  expect(runtime.events.some((event) => event.type === 'message.delta')).toBe(true);
  const persisted = readFileSync(join(runtime.directory, `${sessionId}.json`), 'utf8');
  expect(persisted).not.toContain('fixture-secret-key');
  expect(JSON.parse(persisted).messages.at(-1).text).toBe('The reminder was saved.');
  expect((await runtime.request('submit', params)).status).toBe('completed');
  expect(runtime.tools).toHaveLength(1);
  expect(calls).toBe(2);
});

test('a running turn excludes a second turn and cancellation reaches the provider stream', async () => {
  const baseUrl = await provider((_body, response) => {
    chunk(response, { role: 'assistant', content: 'Partial output' });
  });
  const runtime = client();
  const requestId = randomUUID();
  const params = {
    sessionId: randomUUID(),
    requestId,
    message: 'Keep going',
    apiKey: 'fixture-key',
    baseUrl,
    model: 'fixture-model',
  };
  await runtime.request('submit', params);
  await runtime.until(() => runtime.events.some((event) => event.type === 'message.delta'));
  await expect(runtime.request('submit', { ...params, requestId: randomUUID() })).rejects.toThrow(
    'Another task is running',
  );
  expect((await runtime.request('submit', params)).status).toBe('running');
  await expect(runtime.request('shutdown')).rejects.toThrow('A task is still running');
  await runtime.request('cancel', { runId: requestId });
  await runtime.until(() => runtime.events.some((event) => event.type === 'run.cancelled'));
  expect(runtime.events.some((event) => event.type === 'run.completed')).toBe(false);
});

test('provider errors remain failures and path traversal cannot select a transcript', async () => {
  const runtime = client();
  await expect(runtime.request('submit', { sessionId: '../../outside' })).rejects.toThrow(
    'Invalid session ID',
  );
  const sessionId = randomUUID();
  const requestId = randomUUID();
  await runtime.request('submit', {
    sessionId,
    requestId,
    message: 'Hello',
    apiKey: 'fixture-key',
    baseUrl: 'http://127.0.0.1:1/v1',
    model: 'fixture-model',
  });
  await runtime.until(() => runtime.events.some((event) => event.type === 'run.failed'));
  expect(runtime.events.some((event) => event.type === 'run.completed')).toBe(false);
  const persisted = JSON.parse(readFileSync(join(runtime.directory, `${sessionId}.json`), 'utf8'));
  expect(persisted.requests[requestId].status).toBe('failed');
});

test('a crashed turn is preserved as interrupted and never silently executed again', async () => {
  let calls = 0;
  const baseUrl = await provider((_body, response) => {
    calls++;
    chunk(response, { role: 'assistant', content: 'Partial output' });
  });
  const runtime = client();
  const sessionId = randomUUID();
  const requestId = randomUUID();
  const params = {
    sessionId,
    requestId,
    message: 'A task that will be interrupted',
    apiKey: 'fixture-key',
    baseUrl,
    model: 'fixture-model',
  };
  await runtime.request('submit', params);
  await runtime.until(() => runtime.events.some((event) => event.type === 'message.delta'));
  const exited = once(runtime.process, 'exit');
  runtime.process.kill('SIGKILL');
  await exited;
  const restarted = new RuntimeClient(runtime.directory);
  cleanups.push(() => restarted.close());
  expect((await restarted.request('submit', params)).status).toBe('interrupted');
  await expect(restarted.request('submit', { ...params, requestId: randomUUID() })).rejects.toThrow(
    'interrupted task',
  );
  expect(calls).toBe(1);
  const document = JSON.parse(readFileSync(join(runtime.directory, `${sessionId}.json`), 'utf8'));
  expect(document.agentMessages.some((message: any) => message.role === 'user')).toBe(true);
});
