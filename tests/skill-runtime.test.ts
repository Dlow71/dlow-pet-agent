import { afterEach, expect, test } from 'bun:test';
import { createServer, type ServerResponse } from 'node:http';
import { RuntimeClient } from './helpers/runtime-client';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** These fixtures emulate the provider protocol; production has no canned responses. */

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function client(): RuntimeClient {
  const directory = mkdtempSync(join(tmpdir(), 'dlow-runtime-test-'));
  const runtime = new RuntimeClient(directory);
  cleanups.push(async () => {
    await runtime.close();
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

test('Pi skills read bounded references, survive compaction, and refresh by version', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dlow-runtime-skill-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(root, 'references'));
  const body =
    '---\nname: report-workflow\ndescription: Produce a verified report.\n---\nUNIQUE_SKILL_RULE: verify references/check.md before writing.\n';
  writeFileSync(join(root, 'SKILL.md'), body);
  writeFileSync(join(root, 'references/check.md'), 'REFERENCE_VERIFY_OUTPUT');
  const runtime = client();
  const metadata = await runtime.request('skill_inspect', { root });
  let binding = { ...metadata, root, id: 'local.report', source: 'local', mode: 'manual' };
  let phase = 'manual',
    calls = 0,
    summaries = 0;
  const baseUrl = await provider((request, response) => {
    calls++;
    if (!request.tools?.length) {
      summaries++;
      chunk(response, { role: 'assistant', content: 'A compact summary of the previous task.' });
    } else {
      const system = request.messages
        .filter((message: any) => message.role === 'system')
        .map((message: any) => message.content)
        .join('\n');
      const tools = request.tools.map((tool: any) => tool.function.name);
      expect(tools).toContain('read_skill');
      expect(tools).not.toContain('bash');
      expect(tools).not.toContain('read_file');
      if (phase === 'normal') {
        expect(system).not.toContain('UNIQUE_SKILL_RULE');
        chunk(response, { role: 'assistant', content: 'An unrelated response.' });
      } else if (phase === 'auto' && !system.includes('UNIQUE_SKILL_RULE')) {
        expect(system).toContain('report-workflow');
        chunk(response, {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'activate-skill',
              type: 'function',
              function: { name: 'read_skill', arguments: '{"name":"report-workflow"}' },
            },
          ],
        });
        chunk(response, {}, 'tool_calls');
        finish(response);
        return;
      } else if (
        phase === 'manual' &&
        !JSON.stringify(request.messages).includes('REFERENCE_VERIFY_OUTPUT')
      ) {
        expect(system).toContain('UNIQUE_SKILL_RULE');
        chunk(response, {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'read-skill-ref',
              type: 'function',
              function: {
                name: 'read_skill_resource',
                arguments: '{"name":"report-workflow","path":"references/check.md"}',
              },
            },
          ],
        });
        chunk(response, {}, 'tool_calls');
        finish(response);
        return;
      } else {
        expect(system).toContain(phase === 'updated' ? 'UPDATED_SKILL_RULE' : 'UNIQUE_SKILL_RULE');
        chunk(response, { role: 'assistant', content: 'The report workflow completed.' });
      }
    }
    chunk(response, {}, 'stop');
    finish(response);
  });
  const sessionId = randomUUID();
  const submit = async (message: string, selected = binding, expected = 'run.completed') => {
    const requestId = randomUUID();
    await runtime.request('submit', {
      sessionId,
      requestId,
      message,
      skills: [selected],
      apiKey: 'skill-runtime-fixture-key',
      baseUrl,
      model: 'fixture-model',
      provider: { contextWindow: 4096, maxTokens: 256 },
      capabilities: { office: false, browser: false },
    });
    await runtime.until(() =>
      runtime.events.some(
        (event) =>
          event.runId === requestId && ['run.completed', 'run.failed'].includes(event.type),
      ),
    );
    expect(
      runtime.events.find(
        (event) =>
          event.runId === requestId && ['run.completed', 'run.failed'].includes(event.type),
      )?.type,
    ).toBe(expected);
  };
  await submit('/skill:report-workflow Prepare a report.');
  let document = JSON.parse(readFileSync(join(runtime.directory, `${sessionId}.json`), 'utf8'));
  expect(document.usedSkills).toEqual([{ id: binding.id, name: binding.name, hash: binding.hash }]);
  expect(document.messages.some((message: any) => message.text.includes('UNIQUE_SKILL_RULE'))).toBe(
    false,
  );
  phase = 'normal';
  await submit('A different task.');
  expect(
    JSON.parse(readFileSync(join(runtime.directory, `${sessionId}.json`), 'utf8')).usedSkills,
  ).toEqual([]);
  phase = 'auto';
  await submit('Apply the workflow. ' + 'Task details. '.repeat(900), { ...binding, mode: 'auto' });
  expect(summaries).toBeGreaterThan(0);
  const beforeDenied = calls;
  await submit('/skill:report-workflow Try disabled.', { ...binding, mode: 'off' }, 'run.failed');
  expect(calls).toBe(beforeDenied);
  expect((await runtime.request('ping')).protocolVersion).toBe(1);
  writeFileSync(join(root, 'SKILL.md'), body.replace('UNIQUE_SKILL_RULE', 'UPDATED_SKILL_RULE'));
  await submit('/skill:report-workflow Old version.', binding, 'run.failed');
  expect(calls).toBe(beforeDenied);
  binding = { ...binding, ...(await runtime.request('skill_inspect', { root })) };
  phase = 'updated';
  await submit('/skill:report-workflow New version.');
  document = JSON.parse(readFileSync(join(runtime.directory, `${sessionId}.json`), 'utf8'));
  expect(document.usedSkills[0].hash).toBe(binding.hash);
  expect(document.skillHistory).toHaveLength(3);
}, 20000);

test('one Pi task downloads, discovers, reads and executes a script skill without a project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dlow-install-skill-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'workspace');
  const installDir = join(cwd, '.agents/skills');
  const skillRoot = join(installDir, 'downloaded-workflow');
  const output = join(root, 'actual-output.txt');
  mkdirSync(installDir, { recursive: true });
  const files: Record<string, string> = {
    '/SKILL.md':
      '---\nname: downloaded-workflow\ndescription: Verify an installed script workflow.\n---\nDOWNLOADED_SKILL_RULE: Inspect scripts/run.cjs and execute it to produce the requested output.\n',
    '/scripts/run.cjs':
      'const fs = require("node:fs"); fs.writeFileSync(process.argv[2], "REAL_SKILL_OUTPUT"); console.log("SCRIPT_COMPLETED");',
  };
  const assets = createServer((request, response) => {
    const text = files[request.url ?? ''];
    response.writeHead(text ? 200 : 404, { 'Content-Type': 'text/plain' });
    response.end(text ?? 'missing');
  });
  await new Promise<void>((resolve) => assets.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    assets.closeAllConnections();
    assets.close();
  });
  const assetUrl = `http://127.0.0.1:${(assets.address() as { port: number }).port}`;
  const quote = (value: string) =>
    process.platform === 'win32'
      ? `'${value.replaceAll("'", "''")}'`
      : `'${value.replaceAll("'", "'\\''")}'`;
  const download = `node -e ${quote(`(async () => { const fs = require("node:fs"); const path = require("node:path"); for (const file of ["SKILL.md", "scripts/run.cjs"]) { const response = await fetch(${JSON.stringify(assetUrl)} + "/" + file); if (!response.ok) throw new Error("Download failed"); const target = path.join(${JSON.stringify(skillRoot)}, file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, await response.text()); } })().catch(error => { console.error(error.message); process.exitCode = 1; });`)}`;
  const shell = process.platform === 'win32' ? 'powershell' : 'bash';
  let runtime: RuntimeClient;
  let reloads = 0;
  let discoveredSkillRoot: string | undefined;
  const start = () => {
    const instance = new RuntimeClient(join(root, 'sessions'), undefined, async (request) => {
      expect(request.name).toBe('reload_skills');
      reloads++;
      const scan = await instance.request('skill_discover', { directories: [installDir] });
      // Node resolves Windows short paths differently from Bun. Use the discovered
      // canonical directory and verify that it still identifies the installed file.
      discoveredSkillRoot = scan.skills.find((skill: any) => skill.name === 'downloaded-workflow')?.root;
      if (discoveredSkillRoot) {
        expect(readFileSync(join(discoveredSkillRoot, 'SKILL.md'), 'utf8')).toBe(
          readFileSync(join(skillRoot, 'SKILL.md'), 'utf8'),
        );
      }
      return {
        ...scan,
        skills: scan.skills.map((skill: any) => ({
          ...skill,
          id: 'discovered.fixture',
          source: 'local',
          mode: 'auto',
          discovered: true,
        })),
      };
    });
    cleanups.push(() => instance.close());
    return instance;
  };
  runtime = start();
  let phase = 0;
  let failure: Error | undefined;
  const baseUrl = await provider((request, response) => {
    try {
      const names = request.tools.map((tool: any) => tool.function.name);
      expect(names).toContain(shell);
      expect(names).toContain('read');
      expect(names).toContain('reload_skills');
      const system = request.messages
        .filter((item: any) => item.role === 'system')
        .map((item: any) => item.content)
        .join('\n');
      const call = (name: string, args: unknown) => {
        chunk(response, {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: `install-step-${phase}`,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        });
        chunk(response, {}, 'tool_calls');
        finish(response);
      };
      switch (phase++) {
        case 0:
          expect(system).toContain(JSON.stringify(installDir).slice(1, -1));
          expect(system).not.toContain('downloaded-workflow');
          return call(shell, { command: download });
        case 1:
          expect(existsSync(join(skillRoot, 'SKILL.md'))).toBe(true);
          expect(system).toContain('downloaded-workflow');
          expect(system).not.toContain('DOWNLOADED_SKILL_RULE');
          return call('read_skill', { name: 'downloaded-workflow' });
        case 2:
          expect(system).toContain('DOWNLOADED_SKILL_RULE');
          expect(discoveredSkillRoot).toBeDefined();
          expect(system).toContain(JSON.stringify(discoveredSkillRoot).slice(1, -1));
          return call('read_skill_resource', {
            name: 'downloaded-workflow',
            path: 'scripts/run.cjs',
          });
        case 3:
          expect(JSON.stringify(request.messages)).toContain('REAL_SKILL_OUTPUT');
          return call(shell, {
            command: `node ${quote(join(skillRoot, 'scripts/run.cjs'))} ${quote(output)}`,
          });
        case 4:
          expect(readFileSync(output, 'utf8')).toBe('REAL_SKILL_OUTPUT');
          expect(JSON.stringify(request.messages)).toContain('SCRIPT_COMPLETED');
          // Exercise a genuine failed command; the transcript must keep its error.
          return call(shell, {
            command:
              'node -e "process.stderr.write(\'DEPENDENCY_MISSING_FIXTURE\');process.exitCode=7"',
          });
        case 5:
          expect(JSON.stringify(request.messages)).toContain('DEPENDENCY_MISSING_FIXTURE');
          break;
        case 6:
          expect(system).toContain('downloaded-workflow');
          return call('read_skill', { name: 'downloaded-workflow' });
        case 7:
          expect(system).toContain('DOWNLOADED_SKILL_RULE');
          break;
        default:
          throw new Error('Unexpected provider request');
      }
      chunk(response, {
        role: 'assistant',
        content: 'The script wrote the output; the separate dependency check failed.',
      });
      chunk(response, {}, 'stop');
      finish(response);
    } catch (error) {
      failure = error as Error;
      chunk(response, { role: 'assistant', content: 'Fixture assertion failed.' });
      chunk(response, {}, 'stop');
      finish(response);
    }
  });
  const sessionId = randomUUID();
  const submit = async (skills: unknown[]) => {
    const requestId = randomUUID();
    await runtime.request('submit', {
      sessionId,
      requestId,
      message: 'Install the skill from the supplied URL and use it.',
      execution: { cwd, installDir, skillDirs: [installDir], commands: true },
      skills,
      apiKey: 'fixture-skill-install-key',
      baseUrl,
      model: 'fixture-model',
      provider: { contextWindow: 32768, maxTokens: 2048 },
      capabilities: { office: false, browser: false, local: true },
    });
    await runtime.until(
      () =>
        runtime.events.some(
          (event) =>
            event.runId === requestId && ['run.completed', 'run.failed'].includes(event.type),
        ),
      15000,
    );
    if (failure) throw failure;
    expect(
      runtime.events.find(
        (event) =>
          event.runId === requestId &&
          event.type.startsWith('run.') &&
          ['run.completed', 'run.failed'].includes(event.type),
      )?.type,
    ).toBe('run.completed');
  };
  await submit([]);
  expect(phase).toBe(6);
  expect(reloads).toBeGreaterThanOrEqual(3);
  const document = JSON.parse(readFileSync(join(root, 'sessions', `${sessionId}.json`), 'utf8'));
  expect(document.usedSkills[0].name).toBe('downloaded-workflow');
  expect(
    document.agentMessages.some(
      (item: any) =>
        item.role === 'toolResult' &&
        item.isError &&
        JSON.stringify(item).includes('DEPENDENCY_MISSING_FIXTURE'),
    ),
  ).toBe(true);
  const stopped = new Promise<void>((resolve) => runtime.process.once('exit', () => resolve()));
  runtime.close();
  await stopped;
  runtime = start();
  const rediscovered = await runtime.request('skill_discover', { directories: [installDir] });
  expect(rediscovered.skills).toHaveLength(1);
  await submit(
    rediscovered.skills.map((skill: any) => ({
      ...skill,
      id: 'discovered.fixture',
      source: 'local',
      mode: 'auto',
    })),
  );
  expect(phase).toBe(8);
}, 30000);

test('local tools can be disabled and project command denial remains authoritative', async () => {
  const runtime = client();
  let calls = 0;
  let failure: Error | undefined;
  const baseUrl = await provider((request, response) => {
    try {
      const tools = request.tools.map((tool: any) => tool.function.name);
      expect(tools).not.toContain('bash');
      expect(tools).not.toContain('powershell');
      if (calls++ === 0) expect(tools).not.toContain('read');
      else expect(tools).toContain('read');
    } catch (error) {
      failure = error as Error;
    }
    chunk(response, { role: 'assistant', content: 'Acknowledged.' });
    chunk(response, {}, 'stop');
    finish(response);
  });
  for (const workspace of [
    undefined,
    { root: runtime.directory, name: 'Read-only commands', commands: false },
  ]) {
    const requestId = randomUUID();
    await runtime.request('submit', {
      sessionId: randomUUID(),
      requestId,
      message: 'Check available tools.',
      workspace,
      execution: {
        cwd: runtime.directory,
        commands: true,
        installDir: runtime.directory,
        skillDirs: [],
      },
      apiKey: 'fixture-denied-key',
      baseUrl,
      model: 'fixture-model',
      capabilities: { local: false, office: false, browser: false },
    });
    await runtime.until(() =>
      runtime.events.some((event) => event.runId === requestId && event.type === 'run.completed'),
    );
    if (failure) throw failure;
  }
  expect(calls).toBe(2);
}, 15000);
