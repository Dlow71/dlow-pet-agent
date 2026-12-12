// Compare the first real outgoing request from two packaged Pi runtimes. Only
// aggregate counts and tool names leave the fixture. No production credentials.
import { RuntimeClient } from '../tests/helpers/runtime-client';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const temp = mkdtempSync(join(tmpdir(), 'waven-compare-'));
const project = join(temp, 'task');
mkdirSync(project);
const codeTools = [
  'read',
  'write',
  'edit',
  'ls',
  'find',
  'grep',
  process.platform === 'win32' ? 'powershell' : 'bash',
];
let body: any;
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req) {
    body = await req.json();
    // Deliberately reject. No generated answer is treated as a successful task.
    return Response.json(
      { error: { message: 'Request shape captured; no inference.' } },
      { status: 400 },
    );
  },
});
let previous: unknown;
async function probe(resources: string, index: number) {
  const runtime = new RuntimeClient(join(temp, 'agent-' + index), resolve(resources));
  try {
    body = undefined;
    const requestId = randomUUID();
    await runtime.request('submit', {
      sessionId: randomUUID(),
      requestId,
      hostCredential: 'local-probe',
      baseUrl: new URL('/v1', server.url).href,
      model: 'fixture-chat',
      message: 'Inspect the project and fix the rounding bug. Run the tests.',
      provider: { api: 'openai-completions', contextWindow: 131072, maxTokens: 4096 },
      workspace: { id: 'fixture', name: 'task', root: project, commands: true },
      execution: { cwd: project, installDir: join(temp, 'skills'), skillDirs: [], commands: true },
      capabilities: {
        local: true,
        office: true,
        browser: true,
        subagents: true,
        computer: false,
        canvas: false,
      },
    });
    await runtime.until(() =>
      runtime.events.some((e) => e.runId === requestId && e.type === 'run.failed'),
    );
    assert.ok(body?.tools?.length, 'No usable model request');
    const schemas = codeTools.map(
      (name) => body.tools.find((t: any) => t.function.name === name)?.function,
    );
    assert.ok(schemas.every(Boolean), 'Missing a native coding tool');
    if (previous) assert.deepEqual(schemas, previous, 'A coding tool schema changed');
    previous = schemas;
    const system = body.messages
      .filter((m: any) => m.role === 'system')
      .map((m: any) => m.content)
      .join('');
    console.log(
      JSON.stringify({
        sample: index + 1,
        systemCharacters: system.length,
        toolCharacters: JSON.stringify(body.tools).length,
        toolCount: body.tools.length,
        tools: body.tools.map((t: any) => t.function.name),
        matchedCodingTools: schemas.length,
      }),
    );
  } finally {
    await runtime.close();
  }
}
try {
  const roots = process.argv.slice(2);
  if (!roots.length) roots.push('apps/desktop/resources');
  for (const [i, root] of roots.entries()) await probe(root, i);
} finally {
  server.stop(true);
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
