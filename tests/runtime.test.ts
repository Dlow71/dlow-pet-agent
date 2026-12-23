import { projectSessionJsonl } from '../packages/contracts/src/session-projection';
import { afterEach, expect, test } from 'bun:test';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { RuntimeClient, requestFailure } from './helpers/runtime-client';
import { mkdtempSync, readFileSync, rmSync, copyFileSync, cpSync, constants, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

/** These fixtures emulate the provider protocol; production has no canned responses. */

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

test('compiled runtime loads Office tools on demand and creates an editable file using only bundled Node and JavaScript', async () => {
  const portable = mkdtempSync(join(tmpdir(), 'dlow-portable-'));
  const data = mkdtempSync(join(tmpdir(), 'dlow-portable-data-'));
  const resources = resolve('apps/desktop/resources');
  copyFileSync(
    join(resources, process.platform === 'win32' ? 'node.exe' : 'node'),
    join(portable, process.platform === 'win32' ? 'node.exe' : 'node'),
    constants.COPYFILE_FICLONE,
  );
  for (const file of readdirSync(resources).filter(file => /^runtime.*\.mjs$/.test(file))) copyFileSync(join(resources, file), join(portable, file));
  // The portable runtime now includes its external production dependency tree.
  cpSync(join(resources, 'node_modules'), join(portable, 'node_modules'), { recursive: true });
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
  cleanups.push(async () => {
    await runtime.close();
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
    hostCredential: 'fixture-key',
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
}, 30000);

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

test('Anthropic models use messages protocol, scoped key header, real SSE text and durable history', async () => {
  const runtime=client(); let calls=0;
  const server=createServer(async(request,response)=>{
    expect(new URL(request.url!,'http://localhost').pathname).toBe('/v1/messages'); expect(request.headers['x-api-key']).toBe('fixture-anthropic-key');
    let text='';for await(const part of request)text+=part;
    const body=JSON.parse(text);expect(body.model).toBe('fixture-claude'); expect(body.max_tokens).toBe(2048);calls++;
    response.writeHead(200,{'Content-Type':'text/event-stream'});
    const event=(name:string,value:unknown)=>response.write(`event: ${name}\ndata: ${JSON.stringify(value)}\n\n`);
    event('message_start',{type:'message_start',message:{id:'anthropic-fixture',type:'message',role:'assistant',model:'fixture-claude',content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:10,output_tokens:0}}});
    event('content_block_start',{type:'content_block_start',index:0,content_block:{type:'text',text:''}});
    event('content_block_delta',{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'Anthropic fixture received.'}});
    event('content_block_stop',{type:'content_block_stop',index:0});
    event('message_delta',{type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:6}});
    event('message_stop',{type:'message_stop'}); response.end();
  });
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  cleanups.push(()=>{server.closeAllConnections();server.close();});
  await runtime.request('submit',{sessionId:randomUUID(),requestId:randomUUID(),message:'Check Anthropic',hostCredential:'fixture-anthropic-key',baseUrl:`http://127.0.0.1:${(server.address() as any).port}/v1`,model:'fixture-claude',provider:{api:'anthropic-messages',maxTokens:2048},capabilities:{office:false,browser:false,subagents:false}});
  await runtime.until(()=>runtime.events.some(e=>['run.completed','run.failed'].includes(e.type)));
  expect(runtime.events.filter(e=>e.type==='run.failed')).toEqual([]);
  expect(runtime.events.some(e=>e.type==='message.committed'&&e.payload.message?.text==='Anthropic fixture received.')).toBe(true);
  expect(calls).toBe(1);
});

test('Pi delegation runs isolated agents concurrently, excludes write tools and reports actual findings',async()=>{
  const runtime=client();let concurrent=0;let maximum=0;let children=0;
  const baseUrl=await provider((body,response)=>{
    if(JSON.stringify(body.messages[0]).includes('independent DLOWAPI research assistant')){
      expect(JSON.stringify(body.messages)).not.toContain('PRIVATE_PARENT_CONTEXT');
      expect((body.tools??[]).some((t:any)=>['write','edit','bash','powershell','delegate_tasks','create_reminder'].includes(t.function.name))).toBe(false);
      concurrent++;children++;maximum=Math.max(maximum,concurrent);
      setTimeout(()=>{chunk(response,{role:'assistant',content:'Independent finding '+children});chunk(response,{},'stop');finish(response);concurrent--;},100);
    } else if(!body.messages.some((m:any)=>m.role==='tool')){
      chunk(response,{role:'assistant',tool_calls:[{index:0,id:'delegate-fixture',type:'function',function:{name:'delegate_tasks',arguments:JSON.stringify({tasks:[{name:'Architecture',task:'Review the supplied architecture: local-first desktop.'},{name:'Compatibility',task:'Review Windows and macOS compatibility constraints.'}]})}}]});chunk(response,{},'tool_calls');finish(response);
    }else{
      const result=JSON.parse(body.messages.findLast((m:any)=>m.role==='tool').content);
      expect(result.agents.length).toBe(2);expect(result.agents.every((r:any)=>r.status==='completed'&&r.text.includes('Independent finding'))).toBe(true);
      chunk(response,{role:'assistant',content:'Reviewed both independent findings.'});chunk(response,{},'stop');finish(response);
    }
  });
  await runtime.request('submit',{sessionId:randomUUID(),requestId:randomUUID(),message:'PRIVATE_PARENT_CONTEXT. Delegate two reviews.',hostCredential:'fixture-delegation-key',baseUrl,model:'fixture-model',capabilities:{office:false,browser:false,subagents:true}});
  await runtime.until(()=>runtime.events.some(e=>['run.completed','run.failed'].includes(e.type)));
  expect(runtime.events.filter(e=>e.type==='run.failed')).toEqual([]);expect(children).toBe(2);expect(maximum).toBe(2);
  expect(runtime.events.some(e=>e.type==='tool.progress'&&e.payload.toolName==='delegate_tasks'&&String(e.payload.output).includes('completed'))).toBe(true);
});

test('cancelling the parent settles all active delegated agents without completing the task',async()=>{
  const runtime=client();let children=0;
  let ready!:()=>void;
  const started=new Promise<void>(resolve=>{ready=resolve;});
  const baseUrl=await provider((body,response)=>{
    if(JSON.stringify(body.messages[0]).includes('independent DLOWAPI research assistant')){
      chunk(response,{role:'assistant',content:'Analysis in progress'});
      if(++children===2)ready();
    }else{
      chunk(response,{role:'assistant',tool_calls:[{index:0,id:'delegate-cancel',type:'function',function:{name:'delegate_tasks',arguments:JSON.stringify({tasks:[{name:'First',task:'Review first topic.'},{name:'Second',task:'Review second topic.'}]})}}]});chunk(response,{},'tool_calls');finish(response);
    }
  });
  const requestId=randomUUID();
  await runtime.request('submit',{sessionId:randomUUID(),requestId,message:'Delegate two analyses until cancelled.',hostCredential:'fixture-key',baseUrl,model:'fixture-model',capabilities:{office:false,browser:false,subagents:true}});
  await Promise.race([started,new Promise((_,reject)=>setTimeout(()=>reject(Error('Delegated streams did not start')),5000))]);
  await runtime.request('cancel',{runId:requestId});
  await runtime.until(()=>runtime.events.some(e=>e.type==='run.cancelled'));
  expect(children).toBe(2);
  expect(runtime.events.some(e=>e.type==='tool.progress'&&String(e.payload.output).match(/First · cancelled[\s\S]*Second · cancelled/))).toBe(true);
  expect(runtime.events.some(e=>e.type==='run.completed')).toBe(false);
});

test('compiled runtime sends selected image bytes to vision models without Office and retains them in later turns', async () => {
  const data = mkdtempSync(join(tmpdir(), 'dlow-vision-'));
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  let requests = 0;
  const runtime = new RuntimeClient(data, undefined, (message) => {
    expect(message.name).toBe('read_image_attachment');
    expect(message.args.assetId).toBe('fixture-image');
    return { dataBase64: png, mimeType: 'image/png' };
  });
  cleanups.push(async () => {
    await runtime.close();
    rmSync(data, { recursive: true, force: true });
  });
  const baseUrl = await provider((body, response) => {
    requests++;
    const images = body.messages.flatMap((message: any) =>
      Array.isArray(message.content)
        ? message.content.filter((part: any) => part.type === 'image_url')
        : [],
    );
    expect(images.map((part: any) => part.image_url.url)).toEqual([`data:image/png;base64,${png}`]);
    expect(body.tools.some((tool: any) => tool.function.name === 'read_file')).toBe(false);
    chunk(response, { role: 'assistant', content: 'Image received by the protocol fixture.' });
    chunk(response, {}, 'stop');
    finish(response);
  });
  const sessionId = randomUUID();
  for (const attachments of [
    [{ id: 'fixture-image', name: 'clipboard.png', extension: 'png' }],
    [],
  ]) {
    const requestId = randomUUID();
    await runtime.request('submit', {
      sessionId,
      requestId,
      message: 'Look at this image',
      hostCredential: 'fixture-key',
      baseUrl,
      model: 'fixture-vision',
      provider: { vision: true },
      capabilities: { office: false, browser: false },
      attachments,
    });
    await runtime.until(() =>
      runtime.events.some(
        (event) =>
          event.runId === requestId && ['run.completed', 'run.failed'].includes(event.type),
      ),
    );
    expect(runtime.events.filter((event) => event.type === 'run.failed')).toEqual([]);
  }
  expect(requests).toBe(2);
  expect(runtime.tools).toHaveLength(1);
  const saved = projectSessionJsonl(readFileSync(join(data, 'sessions', `${sessionId}.jsonl`), 'utf8'));
  expect(
    saved.agentMessages
      .filter((message: any) => message.role === 'user')
      .flatMap((message: any) => message.content)
      .filter((part: any) => part.type === 'image'),
  ).toEqual([{ type: 'image', data: png, mimeType: 'image/png' }]);
  const deniedId = randomUUID();
  await runtime.request('submit', {
    sessionId: randomUUID(),
    requestId: deniedId,
    message: 'Image',
    hostCredential: 'fixture-key',
    baseUrl,
    model: 'fixture-text',
    provider: { vision: false },
    capabilities: { office: false, browser: false },
    attachments: [{ id: 'fixture-image', name: 'clipboard.png', extension: 'png' }],
  });
  await runtime.until(() =>
    runtime.events.some((event) => event.runId === deniedId && event.type === 'run.failed'),
  );
  expect(requests).toBe(2);
  expect(runtime.tools).toHaveLength(1);
  let responsesImage: unknown;
  const responsesUrl = await provider((body, response) => {
    responsesImage = body.input
      .flatMap((message: any) => (Array.isArray(message.content) ? message.content : []))
      .find((part: any) => part.type === 'input_image');
    const item = {
      id: 'fixture-image-reply',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [
        { type: 'output_text', text: 'Image received through Responses.', annotations: [] },
      ],
    };
    for (const event of [
      { type: 'response.output_item.done', output_index: 0, item },
      {
        type: 'response.completed',
        response: { id: 'fixture-response', status: 'completed', output: [item] },
      },
    ])
      response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
  const responsesId = randomUUID();
  await runtime.request('submit', {
    sessionId: randomUUID(),
    requestId: responsesId,
    message: 'Look at this image',
    hostCredential: 'fixture-key',
    baseUrl: responsesUrl,
    model: 'fixture-vision',
    provider: { vision: true, api: 'openai-responses' },
    capabilities: { office: false, browser: false },
    attachments: [{ id: 'fixture-image', name: 'clipboard.png', extension: 'png' }],
  });
  await runtime.until(() =>
    runtime.events.some(
      (event) =>
        event.runId === responsesId && ['run.completed', 'run.failed'].includes(event.type),
    ),
  );
  expect(
    runtime.events.filter((event) => event.runId === responsesId && event.type === 'run.failed'),
  ).toEqual([]);
  expect(responsesImage).toMatchObject({
    type: 'input_image',
    image_url: `data:image/png;base64,${png}`,
  });
});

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
        'delegate_tasks',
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
    hostCredential: 'fixture-secret-key',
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
  const persisted = readFileSync(join(runtime.directory, 'sessions', `${sessionId}.jsonl`), 'utf8');
  expect(persisted).not.toContain('fixture-secret-key');
  expect(projectSessionJsonl(persisted).messages.at(-1).text).toBe('The reminder was saved.');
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
    hostCredential: 'fixture-key',
    baseUrl,
    model: 'fixture-model',
  };
  await runtime.request('submit', params);
  await runtime.until(() => runtime.events.some((event) => event.type === 'message.delta'));
  expect(await requestFailure(runtime.request('submit', { ...params, requestId: randomUUID() }))).toContain(
    'Another task is running',
  );
  expect((await runtime.request('submit', params)).status).toBe('running');
  expect(await requestFailure(runtime.request('shutdown'))).toContain('A task is still running');
  await runtime.request('cancel', { runId: requestId });
  await runtime.until(() => runtime.events.some((event) => event.type === 'run.cancelled'));
  expect(runtime.events.some((event) => event.type === 'run.completed')).toBe(false);
});

test('provider errors remain failures and path traversal cannot select a transcript', async () => {
  const runtime = client();
  expect(await requestFailure(runtime.request('submit', { sessionId: '../../outside' }))).toContain(
    'Invalid session ID',
  );
  const sessionId = randomUUID();
  const requestId = randomUUID();
  await runtime.request('submit', {
    sessionId,
    requestId,
    message: 'Hello',
    hostCredential: 'fixture-key',
    baseUrl: 'http://127.0.0.1:1/v1',
    model: 'fixture-model',
  });
  // Unavailable transports now exhaust bounded retries before recording failure.
  await runtime.until(() => runtime.events.some((event) => event.type === 'run.failed'), 20000);
  expect(runtime.events.some((event) => event.type === 'run.completed')).toBe(false);
  const persisted = projectSessionJsonl(readFileSync(join(runtime.directory, 'sessions', `${sessionId}.jsonl`), 'utf8'));
  expect(persisted.requests[requestId].status).toBe('failed');
}, 25000);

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
    hostCredential: 'fixture-key',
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
  const continued = randomUUID();
  expect((await restarted.request('submit', { ...params, requestId: continued })).status).toBe('running');
  await restarted.until(() => restarted.events.some(event => event.runId === continued && event.type === 'message.delta'));
  await restarted.request('cancel', { runId: continued });
  await restarted.until(() => restarted.events.some(event => event.runId === continued && event.type === 'run.cancelled'));
  expect(calls).toBe(2);
  const document = projectSessionJsonl(readFileSync(join(runtime.directory, 'sessions', `${sessionId}.jsonl`), 'utf8'));
  expect(document.agentMessages.some((message: any) => message.role === 'user')).toBe(true);
  expect(document.messages.some((message: any) => message.status === 'streaming')).toBe(false);
  expect(document.messages.find((m: any) => m.role === 'assistant')).toMatchObject({
    text: 'Partial output', status: 'failed',
  });
});

test('bundled Pi coding tools search, edit, create and test real project files, then survive a runtime restart', async () => {
  const project = mkdtempSync(join(tmpdir(), 'dlow-code-project-'));
  cleanups.push(() => rmSync(project, { recursive: true, force: true }));
  writeFileSync(join(project, 'sum.mjs'), 'export const sum = (a, b) => a - b;\n');
  writeFileSync(join(project, 'AGENTS.md'), 'Preserve exported names and verify the sum behavior.');
  const testCode =
    "import {test} from 'node:test';\nimport assert from 'node:assert/strict';\nimport {sum} from './sum.mjs';\ntest('sum adds numbers',()=>assert.equal(sum(2,3),5));\n";
  const steps = [
    { name: 'ls', args: { path: '.' } },
    { name: 'find', args: { pattern: '*.mjs', path: '.' } },
    { name: 'grep', args: { pattern: 'a - b', path: '.', literal: true } },
    { name: 'read', args: { path: 'sum.mjs' } },
    { name: 'edit', args: { path: 'sum.mjs', oldText: 'a - b', newText: 'a + b' } },
    { name: 'write', args: { path: 'sum.test.mjs', content: testCode } },
    { name: process.platform === 'win32' ? 'powershell' : 'bash', args: { command: 'node --test sum.test.mjs', timeout: 10 } },
  ];
  let index = 0;
  const baseUrl = await provider((body, response) => {
    expect(body.messages[0].content).toContain('Preserve exported names');
    const names = body.tools.map((tool: any) => tool.function.name);
    expect(names).toContain('edit');
    expect(names).toContain(process.platform === 'win32' ? 'powershell' : 'bash');
    if (index) {
      const last = body.messages.at(-1);
      expect(last.role).toBe('tool');
      expect(String(last.content)).not.toMatch(
        /ENOENT|not available|Error executing tool|undefined/,
      );
    }
    const step = steps[index++];
    if (step) {
      chunk(response, {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: `coding-${index}`,
            type: 'function',
            function: { name: step.name, arguments: JSON.stringify(step.args) },
          },
        ],
      });
      chunk(response, {}, 'tool_calls');
    } else {
      expect(String(body.messages.at(-1).content)).toContain('pass 1');
      chunk(response, {
        role: 'assistant',
        content: 'Changed sum and verified its real Node test.',
      });
      chunk(response, {}, 'stop');
    }
    finish(response);
  });
  const runtime = client();
  const sessionId = randomUUID();
  const params = {
    sessionId,
    requestId: randomUUID(),
    message: 'Fix sum and add a test',
    hostCredential: 'fixture-code-secret',
    baseUrl,
    model: 'fixture-code-model',
    workspace: { root: project, commands: true },
    capabilities: { office: false, browser: false },
  };
  await runtime.request('submit', params);
  await runtime.until(() =>
    runtime.events.some((event) => ['run.completed', 'run.failed'].includes(event.type)),
  );
  expect(runtime.events.filter((event) => event.type === 'run.failed')).toEqual([]);
  expect(runtime.events.filter((event) => event.type === 'tool.failed')).toEqual([]);
  expect(readFileSync(join(project, 'sum.mjs'), 'utf8')).toContain('a + b');
  expect(readFileSync(join(project, 'sum.test.mjs'), 'utf8')).toBe(testCode);
  const persisted = readFileSync(join(runtime.directory, 'sessions', `${sessionId}.jsonl`), 'utf8');
  expect(persisted).not.toContain('fixture-code-secret');
  expect(
    projectSessionJsonl(persisted).agentMessages.filter((message: any) => message.role === 'toolResult'),
  ).toHaveLength(7);
  await runtime.request('shutdown');
  const restarted = new RuntimeClient(runtime.directory);
  cleanups.push(() => restarted.close());
  expect((await restarted.request('submit', params)).status).toBe('completed');
  expect(index).toBe(8);
});

test('workspace file editing does not grant shell access and source reads cannot escape the chosen project', async () => {
  const project = mkdtempSync(join(tmpdir(), 'dlow-file-project-'));
  cleanups.push(() => rmSync(project, { recursive: true, force: true }));
  let calls = 0;
  const baseUrl = await provider((body, response) => {
    const names = body.tools.map((tool: any) => tool.function.name);
    expect(names).toContain('write');
    expect(names).not.toContain('bash');
    expect(names).not.toContain('powershell');
    if (calls++ === 0) {
      chunk(response, {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'outside-read',
            type: 'function',
            function: { name: 'read', arguments: '{"path":"../private.txt"}' },
          },
        ],
      });
      chunk(response, {}, 'tool_calls');
    } else {
      expect(String(body.messages.at(-1).content)).toContain('outside this workspace');
      chunk(response, {
        role: 'assistant',
        content: 'The selected directory boundary was enforced.',
      });
      chunk(response, {}, 'stop');
    }
    finish(response);
  });
  const runtime = client();
  await runtime.request('submit', {
    sessionId: randomUUID(),
    requestId: randomUUID(),
    message: 'Inspect code',
    hostCredential: 'fixture-key',
    baseUrl,
    model: 'fixture-model',
    workspace: { root: project, commands: false },
  });
  await runtime.until(() => runtime.events.some((event) => event.type === 'run.completed'));
  expect(runtime.events.filter((event) => event.type === 'tool.failed')).toHaveLength(1);
});

test('Pi context compaction keeps the full transcript and projects a durable summary into later requests', async () => {
  let summaryCalls = 0;
  let projected = false;
  const baseUrl = await provider((body, response) => {
    if (!body.tools?.length) {
      summaryCalls++;
      chunk(response, {
        role: 'assistant',
        content: 'The project must preserve public function names and its target number is 123.',
      });
    } else {
      if (JSON.stringify(body.messages).includes('<summary>')) {
        projected = true;
        expect(body.messages[0].role).toBe('system');
        expect(body.messages[0].content).toContain('You are Waven');
        expect(body.messages[0].content).not.toContain('white bear');
        expect(body.tools.map((tool: any) => tool.function.name)).toContain('create_reminder');
      }
      chunk(response, { role: 'assistant', content: 'Remembered the target number 123.' });
    }
    chunk(response, {}, 'stop');
    finish(response);
  });
  const runtime = client();
  writeFileSync(join(runtime.directory, 'pi-agent', 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 1024 } }));
  const sessionId = randomUUID();
  const submit = async (message: string) => {
    const requestId = randomUUID();
    await runtime.request('submit', {
      sessionId,
      requestId,
      message,
      hostCredential: 'fixture-context-secret',
      baseUrl,
      model: 'fixture-model',
    });
    await runtime.until(() =>
      runtime.events.some(
        (event) =>
          event.runId === requestId && ['run.completed', 'run.failed'].includes(event.type),
      ),
    );
    expect(
      runtime.events.filter((event) => event.runId === requestId && event.type === 'run.failed'),
    ).toEqual([]);
  };
  await submit('The target number is 123. Preserve public function names.');
  await submit('What is the target number?');
  const before = projectSessionJsonl(readFileSync(join(runtime.directory, 'sessions', `${sessionId}.jsonl`), 'utf8'));
  expect(before.contextUsage.source).toBe('estimated');
  expect(before.contextUsage.usedTokens).toBeGreaterThan(0);
  expect(before.contextUsage.lastResponse).toBeUndefined();
  await submit('/compact');
  const after = projectSessionJsonl(readFileSync(join(runtime.directory, 'sessions', `${sessionId}.jsonl`), 'utf8'));
  expect(after.agentMessages).toEqual(before.agentMessages);
  expect(readFileSync(join(runtime.directory, 'sessions', `${sessionId}.jsonl`), 'utf8')).toContain('"type":"compaction"');
  expect(summaryCalls).toBeGreaterThanOrEqual(1);
  await submit('Continue using that target.');
  expect(projected).toBe(true);
  // Pi may append a system revision when the device-time prompt crosses a second.
  // Assert the durable conversation itself, including an exact preserved prefix.
  const conversationBefore = before.agentMessages.filter((m: any) => m.role !== 'system');
  const conversationAfter = projectSessionJsonl(readFileSync(join(runtime.directory, 'sessions', `${sessionId}.jsonl`), 'utf8')).agentMessages.filter((m: any) => m.role !== 'system');
  expect(conversationAfter).toHaveLength(conversationBefore.length + 2);
  expect(conversationAfter.slice(0, conversationBefore.length)).toEqual(conversationBefore);
});

test('context usage follows real provider reports, survives runtime restart and resets after compaction', async () => {
  for (const api of ['openai-completions', 'openai-responses']) {
    const baseUrl = await provider((_body, response) => {
      if (api === 'openai-completions') {
        chunk(response, { role: 'assistant', content: 'A short, durable response.' });
        chunk(response, {}, 'stop');
        response.write(
          `data: ${JSON.stringify({
            id: 'usage-fixture',
            object: 'chat.completion.chunk',
            choices: [],
            usage: {
              prompt_tokens: 12000,
              completion_tokens: 1000,
              total_tokens: 13000,
              prompt_tokens_details: { cached_tokens: 8000 },
              completion_tokens_details: { reasoning_tokens: 200 },
            },
          })}\n\n`,
        );
        finish(response);
      } else {
        const item = {
          id: 'usage-message',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'A short, durable response.', annotations: [] }],
        };
        for (const event of [
          { type: 'response.output_item.done', output_index: 0, item },
          {
            type: 'response.completed',
            response: {
              id: 'usage-response',
              status: 'completed',
              output: [item],
              usage: {
                input_tokens: 12000,
                output_tokens: 1000,
                total_tokens: 13000,
                input_tokens_details: { cached_tokens: 8000 },
                output_tokens_details: { reasoning_tokens: 200 },
              },
            },
          },
        ])
          response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        response.end();
      }
    });
    let runtime = client();
    writeFileSync(join(runtime.directory, 'pi-agent', 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 1024 } }));
    const directory = runtime.directory;
    const sessionId = randomUUID();
    const submit = async (message: string) => {
      const requestId = randomUUID();
      await runtime.request('submit', {
        sessionId,
        requestId,
        message,
        hostCredential: 'usage-fixture-secret',
        baseUrl,
        model: 'usage-fixture-model',
        provider: { api, contextWindow: 32000, maxTokens: 4000 },
      });
      await runtime.until(() =>
        runtime.events.some(
          (event) =>
            event.runId === requestId && ['run.completed', 'run.failed'].includes(event.type),
        ),
      );
      expect(
        runtime.events.filter((event) => event.runId === requestId && event.type === 'run.failed'),
      ).toEqual([]);
      return requestId;
    };
    await submit('Private message text must not enter the context usage metadata.');
    const read = () => projectSessionJsonl(readFileSync(join(directory, 'sessions', `${sessionId}.jsonl`), 'utf8'));
    const usage = read().contextUsage;
    expect(usage.source).toBe('provider');
    expect(usage.usedTokens).toBe(13000);
    expect(usage.contextWindow).toBe(32000);
    expect(usage.lastResponse).toEqual({
      inputTokens: 12000,
      outputTokens: 1000,
      cacheReadTokens: 8000,
      reasoningTokens: 200,
    });
    expect(usage.requestEstimate.system).toBeGreaterThan(0);
    expect(usage.requestEstimate.tools).toBeGreaterThan(0);
    expect(JSON.stringify(usage)).not.toContain('Private message');
    expect(JSON.stringify(usage)).not.toContain('usage-fixture-secret');
    const compactId = await submit('/compact');
    const compacted = read().contextUsage;
    expect(compacted.source).toBe('estimated');
    expect(compacted.usedTokens).toBeLessThan(13000);
    expect(compacted.lastResponse).toBeUndefined();
    expect(
      runtime.events
        .filter((event) => event.runId === compactId && event.type === 'context.updated')
        .every((event) => event.payload.usage.source === 'estimated'),
    ).toBe(true);
    await runtime.close();
    runtime = new RuntimeClient(directory);
    cleanups.push(() => runtime.close());
    await runtime.request('ping');
    expect(read().contextUsage).toEqual(compacted);
    await submit('Continue.');
    expect(read().contextUsage.usedTokens).toBe(13000);
    expect(read().contextUsage.source).toBe('provider');
  }
}, 20000);

test('cancelling a running coding command kills its child process and saves a cancelled receipt', async () => {
  const project = mkdtempSync(join(tmpdir(), 'dlow-cancel-code-'));
  cleanups.push(() => rmSync(project, { recursive: true, force: true }));
  const baseUrl = await provider((_body, response) => {
    chunk(response, {
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: 'long-command',
          type: 'function',
          function: {
            name: process.platform === 'win32' ? 'powershell' : 'bash',
            arguments: JSON.stringify({
              command: 'node -e "console.log(process.pid);setInterval(()=>{},1000)"',
              timeout: 60,
            }),
          },
        },
      ],
    });
    chunk(response, {}, 'tool_calls');
    finish(response);
  });
  const runtime = client();
  const requestId = randomUUID();
  await runtime.request('submit', {
    sessionId: randomUUID(),
    requestId,
    message: 'Run a cancellable process',
    hostCredential: 'fixture-key',
    baseUrl,
    model: 'fixture-model',
    workspace: { root: project, commands: true },
  });
  await runtime.until(() =>
    runtime.events.some(
      (event) => event.type === 'tool.progress' && /\d+/.test(String(event.payload.output)),
    ),
  );
  const progress = runtime.events.find(
    (event) => event.type === 'tool.progress' && /\d+/.test(String(event.payload.output)),
  )!;
  const pid = Number(String(progress.payload.output).trim().split('\n')[0]);
  expect(pid).toBeGreaterThan(0);
  await runtime.request('cancel', { runId: requestId });
  await runtime.until(() => runtime.events.some((event) => event.type === 'run.cancelled'));
  expect(() => process.kill(pid, 0)).toThrow();
});

test('computer tools load on demand, send screenshot images to the model and require reloading in a later task', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  const data = mkdtempSync(join(tmpdir(), 'dlow-computer-protocol-'));
  const hostCalls: any[] = [];
  const runtime = new RuntimeClient(data, undefined, (message) => {
    hostCalls.push(message);
    if (message.name === 'check_capability') return { allowed: true };
    if (message.name === 'computer_describe') return { tools: [
      { name: 'js', description: 'Protocol fixture JS tool', inputSchema: { type: 'object', properties: { code: { type: 'string' } } } },
      { name: 'js_reset', description: 'Protocol fixture reset', inputSchema: { type: 'object', properties: {} } },
    ] };
    if (message.name === 'computer_execute') return { isError: false, content: [{ type: 'text', text: 'Protocol fixture screenshot' }, { type: 'image', data: png, mimeType: 'image/png' }] };
    throw new Error(`Unexpected fixture host request: ${message.name}`);
  });
  cleanups.push(async () => { await runtime.close(); rmSync(data, { recursive: true, force: true }); });
  let calls = 0;
  const baseUrl = await provider((body, response) => {
    const names = body.tools.map((tool: any) => tool.function.name);
    const step = calls++;
    if (step === 0 || step === 3) expect(names).not.toContain('cua_repl');
    if (step === 0 || step === 1) {
      const name = step === 0 ? 'load_capability' : 'cua_repl';
      if (step === 1) expect(names).toContain('cua_repl');
      chunk(response, { role: 'assistant', tool_calls: [{ index: 0, id: `computer-${step}`, type: 'function', function: { name, arguments: JSON.stringify(step === 0 ? { capability: 'computer' } : { code: 'await cua.getApp("Calculator")' }) } }] });
      chunk(response, {}, 'tool_calls');
    } else {
      if (step === 2) {
        const images = body.messages.flatMap((message: any) => Array.isArray(message.content) ? message.content.filter((part: any) => part.type === 'image_url') : []);
        expect(images.map((image: any) => image.image_url.url)).toContain(`data:image/png;base64,${png}`);
      }
      chunk(response, { role: 'assistant', content: 'Protocol fixture received the screenshot.' });
      chunk(response, {}, 'stop');
    }
    finish(response);
  });
  const sessionId = randomUUID();
  for (const message of ['Inspect the Calculator using Computer Use', 'A later task']) {
    const requestId = randomUUID();
    await runtime.request('submit', { sessionId, requestId, message, hostCredential: 'computer-fixture-key', baseUrl, model: 'fixture-vision', provider: { vision: true }, capabilities: { computer: true } });
    await runtime.until(() => runtime.events.some((event) => event.runId === requestId && ['run.completed', 'run.failed'].includes(event.type)));
    expect(runtime.events.filter((event) => event.runId === requestId && event.type === 'run.failed')).toEqual([]);
  }
  expect(hostCalls.filter((call) => call.name === 'computer_execute')).toHaveLength(1);
  const saved = readFileSync(join(data, 'sessions', `${sessionId}.jsonl`), 'utf8');
  expect(saved).not.toContain('computer-fixture-key');
  const result = projectSessionJsonl(saved).agentMessages.find((message: any) => message.role === 'toolResult' && message.toolName === 'cua_repl');
  expect(result.content).toContainEqual({ type: 'image', data: png, mimeType: 'image/png' });
});

test('computer loading rejects models without image input before discovering or executing tools', async () => {
  let calls = 0;
  const baseUrl = await provider((body, response) => {
    expect(body.tools.map((tool: any) => tool.function.name)).not.toContain('cua_repl');
    if (calls++ === 0) {
      chunk(response, { role: 'assistant', tool_calls: [{ index: 0, id: 'no-vision', type: 'function', function: { name: 'load_capability', arguments: '{"capability":"computer"}' } }] });
      chunk(response, {}, 'tool_calls');
    } else {
      expect(body.messages.at(-1).content).toContain('Enable image input');
      chunk(response, { role: 'assistant', content: 'Image input must be enabled.' });
      chunk(response, {}, 'stop');
    }
    finish(response);
  });
  const runtime = client();
  await runtime.request('submit', { sessionId: randomUUID(), requestId: randomUUID(), message: 'Control the computer', hostCredential: 'fixture', baseUrl, model: 'text-only', provider: { vision: false }, capabilities: { computer: true } });
  await runtime.until(() => runtime.events.some((event) => event.type === 'run.completed'));
  expect(runtime.tools.map((tool) => tool.name)).toEqual(['check_capability']);
});

test('Responses API preserves Computer Use screenshot blocks across a tool round trip', async () => {
  const data = mkdtempSync(join(tmpdir(), 'dlow-computer-responses-'));
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  const runtime = new RuntimeClient(data, undefined, (message) => {
    if (message.name === 'check_capability') return { allowed: true };
    if (message.name === 'computer_describe') return { tools: [
      { name: 'js', description: 'Responses protocol fixture', inputSchema: { type: 'object', properties: { code: { type: 'string' } } } },
      { name: 'js_reset', description: 'Reset fixture', inputSchema: { type: 'object', properties: {} } },
    ] };
    if (message.name === 'computer_execute') return { content: [{ type: 'image', data: png, mimeType: 'image/png' }] };
    throw new Error('Unexpected host fixture request');
  });
  cleanups.push(async () => { await runtime.close(); rmSync(data, { recursive: true, force: true }); });
  let step = 0;
  const baseUrl = await provider((body, response) => {
    let item: any;
    if (step < 2) {
      item = { type: 'function_call', id: `fc_${step}`, call_id: `call_${step}`, name: step === 0 ? 'load_capability' : 'cua_repl', arguments: JSON.stringify(step === 0 ? { capability: 'computer' } : { code: 'await cua.getApp("Calculator")' }), status: 'completed' };
    } else {
      expect(JSON.stringify(body.input)).toContain(`data:image/png;base64,${png}`);
      expect(JSON.stringify(body.input)).toContain('input_image');
      item = { type: 'message', id: 'final', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Responses protocol fixture received an image.', annotations: [] }] };
    }
    step++;
    for (const event of [
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: `response_${step}`, status: 'completed', output: [item], usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 } } },
    ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
  await runtime.request('submit', { sessionId: randomUUID(), requestId: randomUUID(), message: 'Inspect Calculator', hostCredential: 'responses-fixture-key', baseUrl, model: 'fixture-vision', provider: { api: 'openai-responses', vision: true }, capabilities: { computer: true } });
  await runtime.until(() => runtime.events.some((event) => ['run.completed', 'run.failed'].includes(event.type)));
  expect(runtime.events.filter((event) => event.type === 'run.failed')).toEqual([]);
  expect(runtime.events.filter((event) => event.type === 'tool.failed')).toEqual([]);
  expect(step).toBe(3);
});


test('a future transcript format is rejected without replacing its original bytes', async () => {
  const runtime = client();
  const sessionId = randomUUID();
  const path = join(runtime.directory, 'sessions', `${sessionId}.json`);
  const original = JSON.stringify({ version: 99, id: sessionId, futureData: '保留原文件' });
  writeFileSync(path, original);
  expect(await requestFailure(runtime.request('submit', {
    sessionId, requestId: randomUUID(), message: 'Hello', hostCredential: 'fixture-key',
    baseUrl: 'http://127.0.0.1:1/v1', model: 'fixture-model',
  }))).toContain('requires a newer application');
  expect(readFileSync(path, 'utf8')).toBe(original);
});
