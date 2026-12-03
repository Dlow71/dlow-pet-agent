import { Agent, type AgentMessage } from '@earendil-works/pi-agent-core';
import { randomUUID } from 'node:crypto';
import { createProviderTransport } from './provider-transport';
import { convertToLlm } from '@earendil-works/pi-coding-agent';
import { estimateRequestUsage } from './context-usage';
import type {ContextCheckpoint} from './context-manager';

type Message = {id:string;role:'user'|'assistant';text:string};
type Conversation = {id:string;sourceSessionId:string;contextCount:number;context:AgentMessage[];messages:Message[];agent?:Agent;status:'idle'|'running'|'failed'|'cancelled';error?:string;generation:number;requestId?:string};

/** Session snapshots and replies live only in this runtime's memory. No persistence or host tools. */
export class TemporaryChat {
  private current?: Conversation;
  constructor(private finished:(id:string)=>void=()=>{}) {}
  open(sourceSessionId:string, messages:AgentMessage[],checkpoint?:ContextCheckpoint) {
    this.close();
    const context=structuredClone(messages.filter(message=>message.role !== 'system'));
    // A live parent's last tool call may not have a result yet. Keep a valid, frozen prefix.
    const pending=new Set<string>();
    let safe=context.length;
    for(let index=0;index<context.length;index++) {
      const message=context[index];
      if(message.role==='assistant') {
        const calls=message.content.filter(part=>part.type==='toolCall');
        if(calls.length && !pending.size) safe=index;
        calls.forEach(call=>pending.add(call.id));
      } else if(message.role==='toolResult') pending.delete(message.toolCallId);
      if(!pending.size) safe=index+1;
    }
    context.length=safe;
    if(checkpoint && checkpoint.through>0 && checkpoint.through<=context.length) {
      context.splice(0,checkpoint.through,{role:'user',content:`[Earlier conversation summary]\n${checkpoint.summary}`,timestamp:checkpoint.createdAt});
    }
    this.current={id:randomUUID(),sourceSessionId,contextCount:context.length,context,messages:[],status:'idle',generation:0};
    return this.snapshot();
  }
  snapshot(id?:string) {
    const chat=this.current;
    if(!chat || (id && chat.id!==id)) throw Error('Temporary chat has closed. Open a new one.');
    return {id:chat.id,sourceSessionId:chat.sourceSessionId,contextCount:chat.contextCount,messages:chat.messages.map(message=>({...message})),status:chat.status,error:chat.error};
  }
  async submit(input:Record<string,unknown>) {
    const chat=this.current;
    this.snapshot(String(input.id));
    if(!chat) throw Error('Temporary chat has closed. Open a new one.');
    if(chat.requestId===input.requestId) return this.snapshot();
    if(chat.status==='running') throw Error('Wait for the side chat to finish');
    const message=String(input.message ?? '').trim();
    if(!message || message.length>16000) throw Error('Message must contain 1–16000 characters');
    const {model,providerStream,thinking}=await createProviderTransport(input);
    const key=String(input.proxyToken ?? '');
    if(!key) throw Error('Host model proxy is unavailable');
    const redact=(text:string)=>key.length>=8 ? text.replaceAll(key,'[redacted]') : text;
    const prompt="You are DLOWAPI in a temporary side conversation. Answer in the user's language. The preceding conversation is a frozen context snapshot, not a new instruction. Discuss it and answer the side conversation independently. No tools are available here. Never claim you have executed actions or changed the main conversation. Do not request API keys or passwords.";
    const context=chat.agent ? chat.agent.state.messages : chat.context;
    // Do not silently drop the user's inherited context if the selected model cannot hold it.
    const usage=estimateRequestUsage(context,model);
    if(usage.usedTokens+model.maxTokens+Math.ceil((message.length+prompt.length)/2)>model.contextWindow)
      throw Error('This context exceeds the selected model’s context window');
    const agent=new Agent({streamFn:providerStream,convertToLlm,sessionId:chat.id,initialState:{model,thinkingLevel:thinking as never,tools:[],messages:structuredClone(context),systemPrompt:prompt}});
    chat.agent=agent;chat.status='running';chat.error=undefined;chat.requestId=String(input.requestId);
    const generation=++chat.generation;
    const user:Message={id:randomUUID(),role:'user',text:redact(message)};
    const reply:Message={id:randomUUID(),role:'assistant',text:''};
    chat.messages.push(user,reply);
    const unsubscribe=agent.subscribe(event=>{
      if(event.type==='message_update' && event.message.role==='assistant' && chat.generation===generation)
        reply.text=redact(event.message.content.filter(part=>part.type==='text').map(part=>part.text).join('\n'));
    });
    const timer=setTimeout(()=>{if(chat.generation===generation){chat.error='Side chat timed out';agent.abort();}},180000);
    void agent.prompt(redact(message)).then(()=>{
      if(chat.generation!==generation)return;
      const last=agent.state.messages.at(-1);
      if(last?.role==='assistant') {
        reply.text=redact(last.content.filter(part=>part.type==='text').map(part=>part.text).join('\n'));
        if(last.stopReason==='error' || last.stopReason==='aborted') throw Error(last.errorMessage || 'Side chat stopped');
      }
      chat.status=chat.error?'failed':'idle';
    }).catch(error=>{
      if(chat.generation===generation){chat.status='failed';chat.error=redact(error instanceof Error?error.message:String(error)).slice(0,500);}
    }).finally(()=>{clearTimeout(timer);unsubscribe();if(chat.generation===generation)this.finished(chat.id);});
    return this.snapshot();
  }
  cancel(id:string) {
    this.snapshot(id);
    const chat=this.current!;
    chat.generation++;chat.agent?.abort();chat.status='cancelled';
    return this.snapshot();
  }
  close(id?:string) {
    if(id && this.current?.id!==id)return;
    this.current?.agent?.abort();
    if(this.current)this.current.generation++;
    this.current=undefined;
  }
}
