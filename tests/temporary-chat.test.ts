import {test,expect} from 'bun:test';
import {createServer,type ServerResponse} from 'node:http';
import {mkdtempSync,readFileSync,readdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {RuntimeClient} from './helpers/runtime-client';

test('temporary chat snapshots real context, runs independently, cancels separately and never persists',async()=>{
  const root=mkdtempSync(join(tmpdir(),'dlow-side-chat-'));
  const runtime=new RuntimeClient(root);
  const seen:any[]=[];const held=new Map<string,ServerResponse>();
  const content=(message:any)=>typeof message.content==='string'?message.content:message.content.map((part:any)=>part.text??'').join('');
  const send=(response:ServerResponse,text:string)=>{
    response.write(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:null}]})}\n\n`);
    response.end(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',choices:[{index:0,delta:{},finish_reason:'stop'}]})}\n\ndata: [DONE]\n\n`);
  };
  const server=createServer(async(request,response)=>{
    let text='';for await(const chunk of request)text+=chunk;
    const body=JSON.parse(text);seen.push(body);
    response.writeHead(200,{'Content-Type':'text/event-stream'});
    const last=content(body.messages.at(-1));
    if(last==='hold main' || last==='hold side'){response.flushHeaders();held.set(last,response);}else send(response,'Reply to '+last);
  });
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const base={hostCredential:'local-protocol-fixture',model:'fixture',baseUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}/v1`,provider:{maxTokens:256,contextWindow:131072},capabilities:{subagents:false,office:false,browser:false,local:false}};
  const sessionId=randomUUID();
  const submit=async(message:string)=>{const requestId=randomUUID();await runtime.request('submit',{...base,sessionId,requestId,message});return requestId;};
  const done=(id:string)=>runtime.until(()=>runtime.events.some(event=>event.runId===id && ['run.completed','run.failed','run.cancelled'].includes(event.type)));
  const sideDone=async(id:string)=>{
    const deadline=Date.now()+10000;
    while(Date.now()<deadline){const value=await runtime.request('side_chat_state',{id});if(value.status!=='running')return value;await new Promise(resolve=>setTimeout(resolve,20));}
    throw Error('Temporary response did not finish');
  };
  try{
    await done(await submit('Main context: project orchard'));
    const before=readFileSync(join(root,'sessions',sessionId+'.jsonl'),'utf8');
    const side=await runtime.request('side_chat_open',{sessionId});
    expect(side.contextCount).toBeGreaterThan(1);expect(side.messages).toEqual([]);
    await runtime.request('side_chat_submit',{...base,id:side.id,requestId:randomUUID(),message:'side topic'});
    const first=await sideDone(side.id);
    expect(first.messages.map((message:any)=>message.text)).toEqual(['side topic','Reply to side topic']);
    expect(seen.at(-1).messages.some((message:any)=>content(message).includes('project orchard'))).toBe(true);
    expect(seen.at(-1).tools??[]).toEqual([]);
    expect(readFileSync(join(root,'sessions',sessionId+'.jsonl'),'utf8')).toBe(before);
    expect(readdirSync(join(root,'sessions'))).toEqual([sessionId+'.jsonl']);
    const main=await submit('hold main');
    const deadline=Date.now()+10000;while(!held.has('hold main')&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
    expect(held.has('hold main')).toBe(true);
    await runtime.request('side_chat_submit',{...base,id:side.id,requestId:randomUUID(),message:'independent follow-up'});
    expect((await sideDone(side.id)).status).toBe('idle');
    const follow=seen.find(body=>content(body.messages.at(-1))==='independent follow-up');
    expect(follow.messages.some((message:any)=>content(message)==='side topic')).toBe(true);
    expect(follow.messages.some((message:any)=>content(message)==='hold main')).toBe(false);
    const second=await runtime.request('side_chat_open',{sessionId});
    expect(second.contextCount).toBeGreaterThan(side.contextCount);
    await runtime.request('side_chat_submit',{...base,id:second.id,requestId:randomUUID(),message:'hold side'});
    const cancelDeadline=Date.now()+10000;while(!held.has('hold side')&&Date.now()<cancelDeadline)await new Promise(resolve=>setTimeout(resolve,20));
    const cancelled=await runtime.request('side_chat_cancel',{id:second.id});expect(cancelled.status).toBe('cancelled');
    expect(runtime.events.some(event=>event.runId===main && event.type==='run.cancelled')).toBe(false);
    send(held.get('hold main')!,'Main continued');await done(main);
    const mainBody=seen.find(body=>content(body.messages.at(-1))==='hold main');
    expect(JSON.stringify(mainBody)).not.toContain('side topic');
    await runtime.request('side_chat_close',{id:second.id});
    let error='';try{await runtime.request('side_chat_state',{id:second.id});}catch(e){error=String(e);}expect(error).toContain('closed');
    expect(readdirSync(join(root,'sessions'))).toEqual([sessionId+'.jsonl']);expect(runtime.tools).toEqual([]);
    // Old checkpoints remain a read-only fallback, including for temporary chat.
    const legacyId=randomUUID();
    const legacyPath=join(root,'sessions',legacyId+'.json');
    const saved={version:1,id:legacyId,title:'Legacy',createdAt:1,updatedAt:1,messages:[],requests:{},operations:{},agentMessages:[{role:'user',content:'Old uncompressed text',timestamp:1},{role:'assistant',content:[{type:'text',text:'Old answer'}],timestamp:2}],contextCheckpoint:{summary:'Orchard decisions preserved in summary',through:2,historyLength:2,createdAt:3}};
    writeFileSync(legacyPath,JSON.stringify(saved));
    const checkpointBytes=readFileSync(legacyPath,'utf8');
    const compacted=await runtime.request('side_chat_open',{sessionId:legacyId});
    await runtime.request('side_chat_submit',{...base,id:compacted.id,requestId:randomUUID(),message:'summary check '+base.hostCredential});
    await sideDone(compacted.id);
    const last=seen.at(-1);
    expect(last.messages.some((message:any)=>content(message).includes('Orchard decisions preserved in summary'))).toBe(true);
    expect(last.messages.some((message:any)=>content(message)==='Old uncompressed text')).toBe(false);
    expect(JSON.stringify(last)).not.toContain(base.hostCredential);
    expect(readFileSync(legacyPath,'utf8')).toBe(checkpointBytes);
  }finally{await runtime.close();server.closeAllConnections();server.close();rmSync(root,{recursive:true,force:true});}
},45000);
