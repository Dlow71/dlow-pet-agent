import { projectSessionJsonl } from '../packages/contracts/src/session-projection';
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

test('native Pi skills use read, enforce manual/off/hash policies and retain activation provenance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dlow-native-skill-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'references'));
  const body = '---\nname: report-workflow\ndescription: Produce a verified report.\n---\nUNIQUE_SKILL_RULE: read references/check.md before writing.\n';
  writeFileSync(join(root, 'SKILL.md'), body);
  writeFileSync(join(root, 'references/check.md'), 'REFERENCE_VERIFY_OUTPUT');
  const runtime = client();
  let binding = { ...(await runtime.request('skill_inspect', { root })), root, id: 'local.report', source: 'local', mode: 'manual' };
  let phase = 'manual', step = 0, calls = 0;
  const baseUrl = await provider((request, response) => {
    calls++;
    const names = request.tools.map((tool: any) => tool.function.name);
    expect(names).toContain('read'); expect(names).not.toContain('read_skill'); expect(names).not.toContain('read_skill_resource');
    const system = request.messages.filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n');
    if (phase === 'normal') expect(system).not.toContain('report-workflow');
    if (phase === 'auto') expect(system).toContain('report-workflow');
    if ((phase === 'manual' || phase === 'auto') && step++ === 0) {
      if (phase === 'manual') expect(JSON.stringify(request.messages)).toContain('UNIQUE_SKILL_RULE');
      chunk(response, { role: 'assistant', tool_calls: [{ index: 0, id: `${phase}-read`, type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: join(root, phase === 'manual' ? 'references/check.md' : 'SKILL.md') }) } }] });
      chunk(response, {}, 'tool_calls');
    } else {
      if (phase === 'manual') expect(JSON.stringify(request.messages)).toContain('REFERENCE_VERIFY_OUTPUT');
      if (phase === 'updated') expect(JSON.stringify(request.messages)).toContain('UPDATED_SKILL_RULE');
      chunk(response, { role: 'assistant', content: 'Verified workflow.' }); chunk(response, {}, 'stop');
    }
    finish(response);
  });
  const sessionId = randomUUID();
  const submit = async (message: string, selected = binding, expected = 'run.completed') => {
    const requestId = randomUUID();
    await runtime.request('submit', { sessionId, requestId, message, skills: [selected], hostCredential: 'skill-fixture-host-secret', baseUrl, model: 'fixture', capabilities: { office: false, browser: false, subagents: false } });
    await runtime.until(() => runtime.events.some(e => e.runId === requestId && ['run.completed', 'run.failed'].includes(e.type)));
    expect(runtime.events.find(e => e.runId === requestId && ['run.completed', 'run.failed'].includes(e.type))?.type).toBe(expected);
  };
  const read = () => projectSessionJsonl(readFileSync(join(runtime.directory, 'sessions', `${sessionId}.jsonl`), 'utf8'));
  await submit('/skill:report-workflow Prepare report.');
  expect(read().usedSkills).toEqual([{ id: binding.id, name: binding.name, hash: binding.hash }]);
  phase = 'normal'; step = 0; await submit('Unrelated task.'); expect(read().usedSkills).toEqual([]);
  phase = 'auto'; step = 0; await submit('Apply workflow.', { ...binding, mode: 'auto' });
  const before = calls;
  await submit('/skill:report-workflow Disabled.', { ...binding, mode: 'off' }, 'run.failed'); expect(calls).toBe(before);
  writeFileSync(join(root, 'SKILL.md'), body.replace('UNIQUE_SKILL_RULE', 'UPDATED_SKILL_RULE'));
  await submit('/skill:report-workflow Changed.', binding, 'run.failed'); expect(calls).toBe(before);
  binding = { ...binding, ...(await runtime.request('skill_inspect', { root })) }; phase = 'updated';
  await submit('/skill:report-workflow Updated.'); expect(read().usedSkills[0].hash).toBe(binding.hash);
  expect(read().skillHistory).toHaveLength(3);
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
    const instance = new RuntimeClient(root, undefined, async (request) => {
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
          expect(JSON.stringify(request.messages)).toContain('downloaded-workflow');
          expect(system).not.toContain('DOWNLOADED_SKILL_RULE');
          return call('read', { path: join(skillRoot, 'SKILL.md') });
        case 2:
          expect(JSON.stringify(request.messages)).toContain('DOWNLOADED_SKILL_RULE');
          expect(discoveredSkillRoot).toBeDefined();
          expect(JSON.stringify(request.messages)).toContain(JSON.stringify(discoveredSkillRoot).slice(1, -1));
          return call('read', { path: join(skillRoot, 'scripts/run.cjs') });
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
          expect(JSON.stringify(request.messages)).toContain('downloaded-workflow');
          return call('read', { path: join(skillRoot, 'SKILL.md') });
        case 7:
          expect(JSON.stringify(request.messages)).toContain('DOWNLOADED_SKILL_RULE');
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
      hostCredential: 'fixture-skill-install-key',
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
  const transcript = () => projectSessionJsonl(readFileSync(join(root, 'sessions', `${sessionId}.jsonl`), 'utf8'));
  const document = transcript();
  // Discovery uses the native long path. The read tool deliberately receives
  // the original path, which can include a Windows short TEMP alias.
  expect(document.usedSkills).toEqual([
    { id: 'discovered.fixture', name: 'downloaded-workflow', hash: expect.any(String) },
  ]);
  expect(document.skillHistory).toHaveLength(1);
  expect(runtime.events.filter(e => e.type === 'skill.activated')).toHaveLength(1);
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
  const restored = transcript();
  expect(restored.usedSkills).toEqual(document.usedSkills);
  expect(restored.skillHistory).toHaveLength(2);
  expect(restored.skillHistory[0]).toEqual(document.skillHistory[0]);
  expect(restored.skillHistory[1].runId).not.toBe(document.skillHistory[0].runId);
  expect(runtime.events.filter(e => e.type === 'skill.activated')).toHaveLength(1);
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
      hostCredential: 'fixture-denied-key',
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
