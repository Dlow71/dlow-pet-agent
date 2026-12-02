import { expect, test } from 'bun:test';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { RuntimeClient } from './helpers/runtime-client';

test('full access executes real commands without approvals and reverting restores local and project limits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dlow-access-'));
  const project = join(root, 'project');
  mkdirSync(project);
  const outside = join(root, 'outside.txt');
  writeFileSync(outside, 'outside fixture');
  const runtime = new RuntimeClient(join(root, 'sessions'), undefined, message => {
    if (message.name === 'reload_skills') return { skills: [] }; // Empty fixture catalog after a command.
    throw Error(`Unexpected host approval/tool: ${message.name}`);
  });
  const shell = process.platform === 'win32' ? 'powershell' : 'bash';
  const cases = [
    { mode: 'default', project: true }, { mode: 'full', project: true }, { mode: 'default', project: true },
    { mode: 'default', project: false }, { mode: 'full', project: false }, { mode: 'default', project: false },
  ];
  const seen: any[][] = cases.map(() => []);
  let current = 0;
  const stream = (response: ServerResponse, delta: unknown, reason = 'stop') => {
    response.write(`data: ${JSON.stringify({id:'access-fixture',object:'chat.completion.chunk',created:1700000000,model:'fixture',choices:[{index:0,delta,finish_reason:null}]})}\n\n`);
    response.end(`data: ${JSON.stringify({id:'access-fixture',object:'chat.completion.chunk',choices:[{index:0,delta:{},finish_reason:reason}]})}\n\ndata: [DONE]\n\n`);
  };
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text);
    const turn = seen[current].push(body);
    response.writeHead(200, {'Content-Type':'text/event-stream'});
    const entry = cases[current];
    const marker = join(root, `command-${current}.txt`);
    if (entry.mode === 'full' && turn === 1) {
      const command = process.platform === 'win32'
        ? `[System.IO.File]::WriteAllText('${marker.replaceAll("'", "''")}','real command ${current}')`
        : `printf 'real command ${current}' > '${marker.replaceAll("'", "'\\''")}'`;
      stream(response, {role:'assistant',tool_calls:[{index:0,id:`shell-${current}`,type:'function',function:{name:shell,arguments:JSON.stringify({command})}}]}, 'tool_calls');
    } else if ((entry.mode === 'full' && turn === 2) || (entry.project && turn === 1)) {
      stream(response, {role:'assistant',tool_calls:[{index:0,id:`read-${current}`,type:'function',function:{name:'read',arguments:JSON.stringify({path:entry.mode === 'full' ? marker : outside})}}]}, 'tool_calls');
    } else stream(response, {role:'assistant',content:'Local access fixture completed.'});
  });
  await new Promise<void>(done => server.listen(0,'127.0.0.1',done));
  const baseUrl = `http://127.0.0.1:${(server.address() as {port:number}).port}/v1`;
  const sessionId = randomUUID();
  try {
    for (current = 0; current < cases.length; current++) {
      const entry = cases[current];
      const requestId = randomUUID();
      await runtime.request('submit', { sessionId, requestId, accessMode:entry.mode, message:`Access check ${current}`, hostCredential:'local-protocol-fixture',baseUrl,model:'fixture',capabilities:{local:false,subagents:false},
        execution:{cwd:project,commands:false,installDir:join(project,'.agents/skills'),skillDirs:[]},
        ...(entry.project ? {workspace:{root:project,name:'Project',commands:false}} : {}),
      });
      await runtime.until(() => runtime.events.some(event => event.runId === requestId && ['run.completed','run.failed'].includes(event.type)),20000);
      expect(runtime.events.filter(event => event.runId === requestId && event.type === 'run.failed')).toEqual([]);
      const first = seen[current][0];
      const names = first.tools.map((tool:any) => tool.function.name);
      expect(names.includes(shell)).toBe(entry.mode === 'full');
      expect(names.includes('read')).toBe(entry.mode === 'full' || entry.project);
      const system = first.messages.filter((message:any) => message.role === 'system').map((message:any) => message.content).join('\n');
      expect(system.includes('Full access mode is enabled')).toBe(entry.mode === 'full');
      if (entry.mode === 'full') {
        expect(system).toContain('do not ask for routine command, file, or browser approval');
        expect(readFileSync(join(root,`command-${current}.txt`),'utf8')).toBe(`real command ${current}`);
        const readResult = seen[current].at(-1).messages.findLast((message:any) => message.role === 'tool');
        expect(JSON.stringify(readResult.content)).toContain(`real command ${current}`);
        expect(runtime.events.filter(event => event.runId === requestId && event.type === 'tool.failed')).toEqual([]);
      } else if (entry.project) {
        const readResult = seen[current].at(-1).messages.findLast((message:any) => message.role === 'tool');
        expect(JSON.stringify(readResult.content)).toMatch(/outside|escape|within/i);
        expect(JSON.stringify(readResult.content)).not.toContain('outside fixture');
      }
    }
    expect(runtime.tools.every(message => message.name === 'reload_skills')).toBe(true);
  } finally {
    await runtime.close();
    server.closeAllConnections(); server.close();
    rmSync(root,{recursive:true,force:true});
  }
},90000);
