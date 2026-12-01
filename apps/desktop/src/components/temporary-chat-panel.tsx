import {useEffect,useRef,useState} from 'react';
import {ArrowUp,LoaderCircle,MessageCircle,RefreshCw,Square} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {MarkdownBody} from 'pi-web/components';
import {command,native,webWorkbench} from '../host';

type State={id:string;sourceSessionId:string;contextCount:number;messages:{id:string;role:'user'|'assistant';text:string}[];status:'idle'|'running'|'failed'|'cancelled';error?:string};
export function TemporaryChatPanel({sessionId,title,visible,onBrowserOpened}:{sessionId:string;title:string;visible:boolean;onBrowserOpened:()=>void}){
  const {t}=useTranslation();
  const [state,setState]=useState<State>();
  const [draft,setDraft]=useState('');
  const [error,setError]=useState('');
  const [pending,setPending]=useState(false);
  const [revision,setRevision]=useState(0);
  const textarea=useRef<HTMLTextAreaElement>(null);
  const bottom=useRef<HTMLDivElement>(null);
  const follow=useRef(true);
  const requestId=useRef<string|undefined>(undefined);
  const current=useRef<State|undefined>(undefined);current.current=state;
  useEffect(()=>{
    if(!native&&!webWorkbench){setError('Open the desktop app to use side chat.');return;}
    let disposed=false;let id:string|undefined;let timer:ReturnType<typeof setTimeout>;
    setState(undefined);setError('');setDraft('');requestId.current=undefined;
    const poll=async()=>{
      try{const next=await command<State>('side_chat_action',{id,action:'state'});if(!disposed){setState(next);timer=setTimeout(poll,next.status==='running'?350:1500);}}
      catch(error){if(!disposed)setError(String(error));}
    };
    void command<State>('side_chat_open',{sessionId}).then(next=>{id=next.id;if(disposed){void command('side_chat_action',{id,action:'close'}).catch(()=>{});return;}setState(next);void poll();}).catch(error=>{if(!disposed)setError(String(error));});
    return()=>{disposed=true;clearTimeout(timer);if(id)void command('side_chat_action',{id,action:'close'}).catch(()=>{});};
  },[sessionId,revision]);
  useEffect(()=>{if(visible)textarea.current?.focus();},[visible,state?.id]);
  useEffect(()=>{if(follow.current)bottom.current?.scrollIntoView({block:'end'});},[state?.messages.map(message=>message.text).join(''),visible]);
  const busy=pending||state?.status==='running';
  const send=async()=>{
    if(!draft.trim() || !state || busy)return;
    const id=state.id;const text=draft.trim();requestId.current??=crypto.randomUUID();setPending(true);setError('');
    try{
      const next=await command<State>('side_chat_action',{id,action:'send',message:text,requestId:requestId.current});
      if(current.current?.id===id){setState(next);setDraft('');requestId.current=undefined;follow.current=true;}
    }catch(error){if(current.current?.id===id)setError(String(error));}finally{setPending(false);}
  };
  return <section className="temporary-chat-panel" hidden={!visible} aria-label={t('Side chat')}>
    <div className="temporary-chat-context"><MessageCircle size={15}/><div><strong>{t('Temporary conversation')}</strong><span title={title}>{t('Context from {{title}}',{title:title || t('New conversation')})}</span></div><button className="icon-button" title={t('Start new side chat')} aria-label={t('Start new side chat')} onClick={()=>setRevision(value=>value+1)}><RefreshCw size={14}/></button></div>
    <div className="temporary-chat-messages" onScroll={event=>{const el=event.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<70;}}>
      {!state && !error && <div className="temporary-chat-empty"><LoaderCircle size={23} className="browser-loading"/>{t('Preparing context…')}</div>}
      {state && !state.messages.length && <div className="temporary-chat-empty"><MessageCircle size={28} strokeWidth={1.3}/><h2>{t('Explore a different direction')}</h2><p>{t('Ask about this conversation without interrupting it. This chat disappears when closed.')}</p></div>}
      {state?.messages.map(message=><article className={'temporary-message temporary-message-'+message.role} key={message.id}>{message.role==='assistant'?message.text?<MarkdownBody className="desktop-chat-markdown" isStreaming={state.status==='running'} onOpenLink={(href,options)=>{
        void command<{kind:string}>('open_chat_link',{sessionId:state.sourceSessionId,href,external:options?.external??false}).then(result=>{if(result.kind==='browser')onBrowserOpened();}).catch(error=>setError(String(error)));
      }}>{message.text}</MarkdownBody>:state.status==='running'?<span className="thinking-dots">•••</span>:null:message.text}</article>)}
      <div ref={bottom}/>
    </div>
    {(error || state?.error)&&<p role="alert" className="browser-error">{t((error||state?.error||'').replace(/^Error: /,''))}</p>}
    <form className="temporary-chat-composer" onSubmit={event=>{event.preventDefault();void send();}}>
      <textarea ref={textarea} aria-label={t('Message side chat')} placeholder={t('Ask a follow-up…')} value={draft} maxLength={16000} rows={3} onChange={event=>{setDraft(event.target.value);requestId.current=undefined;}}
        onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();void send();}}}/>
      <div><span>{t('Not saved to history')}</span>{state?.status==='running'?<button type="button" className="temporary-chat-send" aria-label={t('Stop side chat')} onClick={()=>void command<State>('side_chat_action',{id:state.id,action:'cancel'}).then(setState).catch(error=>setError(String(error)))}><Square size={13}/></button>:<button type="submit" className="temporary-chat-send" aria-label={t('Send side message')} disabled={!state||busy||!draft.trim()}>{pending?<LoaderCircle size={16} className="browser-loading"/>:<ArrowUp size={17}/>}</button>}</div>
    </form>
  </section>;
}
