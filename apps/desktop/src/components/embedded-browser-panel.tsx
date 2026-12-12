import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,ArrowUpRight,ExternalLink,Globe,LoaderCircle,Plus,RefreshCw,Terminal,MessageCircle,X,Eye} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {command,native} from '../host';
import {BrowserPanel} from './browser-panel';

type Tab={id:string;url:string;title:string;loading:boolean};
type BrowserState={tabs:Tab[];active:string|null;shared?:string|null};

export function EmbeddedBrowserPanel({sessionId,revision,visible,onTool}:{sessionId:string;revision:number;visible:boolean;onTool:(tool:'terminal'|'chat')=>void}) {
  const {t}=useTranslation();
  const [state,setState]=useState<BrowserState>({tabs:[],active:null});
  const [address,setAddress]=useState('');
  const [error,setError]=useState('');
  const [pending,setPending]=useState(false);
  const [assistant,setAssistant]=useState(false);
  const editing=useRef(false);
  const lastUrl=useRef('');
  const surface=useRef<HTMLDivElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const mounted=useRef(true);
  const layoutQueue=useRef(Promise.resolve());
  const active=state.tabs.find(tab=>tab.id===state.active);
  const hasPage=!!active?.url && !assistant;
  const apply=(next:BrowserState)=>{if(mounted.current)setState(next);};
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{setAssistant(false);},[revision]);
  useEffect(()=>{
    if(!native)return;
    const revoke=()=>{void command('embedded_browser_action',{action:'revoke'}).catch(()=>{});};
    if(!visible||assistant)revoke();
    return revoke;
  },[visible,assistant,sessionId]);
  useEffect(()=>{
    if(!native)return;
    let disposed=false;
    const update=()=>command<BrowserState>('embedded_browser_action',{action:'state'}).then(next=>{if(!disposed)apply(next);}).catch(error=>{if(!disposed)setError(String(error));});
    void update();
    const timer=setInterval(()=>{if(!document.hidden)void update();},700);
    return()=>{disposed=true;clearInterval(timer);};
  },[revision]);
  useEffect(()=>{
    const url=active?.url ?? '';
    if(lastUrl.current!==url && !editing.current){lastUrl.current=url;setAddress(url);}
  },[active?.url]);
  useEffect(()=>{
    editing.current=false;lastUrl.current=active?.url ?? '';setAddress(active?.url ?? '');
  },[state.active]);
  useEffect(()=>{
    if(!native)return;
    const element=surface.current;
    let frame=0;let disposed=false;
    let last='';
    const update=()=>{
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(()=>{
        const box=element?.getBoundingClientRect();
        const blocked=!!document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], .floating-panel-positioner:not([aria-hidden="true"])');
        const show=visible && hasPage && !!box && box.width>1 && box.height>1 && !document.hidden && !blocked;
        const args={visible:show,bounds:show && box?{x:box.x,y:box.y,width:box.width,height:box.height}:null};
        const serialized=JSON.stringify(args);if(serialized===last)return;last=serialized;
        layoutQueue.current=layoutQueue.current.then(()=>{if(!disposed)return command('embedded_browser_layout',args);}).catch(error=>{if(!disposed)setError(String(error));});
      });
    };
    const observer=new ResizeObserver(update);if(element)observer.observe(element);
    const overlays=new MutationObserver(update);overlays.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['open','aria-hidden','hidden','data-state']});
    // Position can change without a size change (sidebar, tab and modal transitions).
    window.addEventListener('resize',update);document.addEventListener('visibilitychange',update);
    update();
    return()=>{disposed=true;cancelAnimationFrame(frame);observer.disconnect();overlays.disconnect();window.removeEventListener('resize',update);document.removeEventListener('visibilitychange',update);layoutQueue.current=layoutQueue.current.then(()=>command('embedded_browser_layout',{visible:false})).catch(()=>{});};
  },[visible,hasPage,state.active,assistant]);
  const action=async(name:string,id?:string)=>{
    setError('');
    try{
      const next=await command<BrowserState>('embedded_browser_action',{action:name,id,sessionId});apply(next);
      if(['new','select'].includes(name)){setAssistant(false);editing.current=false;if(name==='new')input.current?.focus();}
    }catch(error){setError(String(error));}
  };
  const open=async()=>{
    if(!address.trim()||pending)return;
    setPending(true);setError('');
    try{
      await command('open_chat_link',{sessionId,href:address.trim(),replace:true});
      editing.current=false;setAssistant(false);
      const next=await command<BrowserState>('embedded_browser_action',{action:'state'});apply(next);
      const current=next.tabs.find(tab=>tab.id===next.active);setAddress(current?.url ?? address);lastUrl.current=current?.url ?? '';
    }catch(error){setError(String(error));}finally{if(mounted.current)setPending(false);}
  };
  if(!native)return <div className="embedded-browser-panel" hidden={!visible}><BrowserPanel sessionId={sessionId} revision={revision}/></div>;
  return <section className="embedded-browser-panel" aria-label={t('Browser')} hidden={!visible}>
    <div className="browser-tabstrip" role="tablist" aria-label={t('Browser tabs')}>
      {state.tabs.map(tab=><div className={'browser-tab '+(!assistant && tab.id===state.active?'active':'')} key={tab.id}>
        <button role="tab" aria-selected={!assistant && tab.id===state.active} title={tab.url || t('New tab')} onClick={()=>void action('select',tab.id)}>
          {tab.loading?<LoaderCircle size={13} className="browser-loading"/>:<Globe size={13}/>}<span>{tab.title || (tab.url ? new URL(tab.url).hostname || t('Local document') : t('New tab'))}</span>
        </button>
        <button className="browser-tab-close" aria-label={t('Close browser tab')} onClick={()=>void action('close',tab.id)}><X size={12}/></button>
      </div>)}
      <button className="icon-button" aria-label={t('New tab')} title={t('New tab')} onClick={()=>void action('new')}><Plus size={16}/></button>
      <button className={'icon-button assistant-browser-toggle '+(assistant?'active':'')} aria-label={t('Assistant browser')} title={t('Assistant browser')} onClick={()=>setAssistant(value=>!value)}><Eye size={16}/></button>
    </div>
    <form className="embedded-browser-toolbar" onSubmit={event=>{event.preventDefault();void open();}}>
      <div className="browser-navigation">
        <button type="button" className="icon-button" disabled={!hasPage} aria-label={t('Back')} onClick={()=>void action('back')}><ArrowLeft size={15}/></button>
        <button type="button" className="icon-button" disabled={!hasPage} aria-label={t('Forward')} onClick={()=>void action('forward')}><ArrowRight size={15}/></button>
        <button type="button" className="icon-button" disabled={!hasPage} aria-label={t('Reload page')} onClick={()=>void action('reload')}><RefreshCw size={14}/></button>
      </div>
      <div className="embedded-address-field"><Globe size={14}/><input ref={input} aria-label={t('Website or document address')} placeholder={t('Search or enter address')} value={address} spellCheck={false} autoCapitalize="off" autoCorrect="off"
        onFocus={event=>{event.currentTarget.select();}} onChange={event=>{editing.current=true;setAddress(event.target.value);}}
        onKeyDown={event=>{if(event.key==='Escape'){editing.current=false;setAddress(active?.url ?? '');input.current?.blur();}}}/>
        <button type="submit" className="icon-button" disabled={pending || !address.trim()} title={t('Go to address')} aria-label={t('Go to address')}>{pending?<LoaderCircle size={15} className="browser-loading"/>:<ArrowUpRight size={15}/>}</button>
      </div>
      <button type="button" className="icon-button" disabled={!active?.url} title={t('Open in system browser')} aria-label={t('Open in system browser')} onClick={()=>void action('external')}><ExternalLink size={15}/></button>
    </form>
    {hasPage && active && /^https?:/.test(active.url) &&
      <div className="browser-share" data-shared={!!state.shared}>
        <span>{state.shared?t('Sharing this tab for one message'):t('Sharing lets the model read and operate this tab for one message.')}</span>
        <button disabled={!state.shared && active.loading} onClick={()=>void action(state.shared?'revoke':'share',active.id)}>
          {state.shared?t('Take back control'):t('Share next turn')}
        </button>
      </div>}
    {error && <p className="browser-error" role="alert">{t(error.replace(/^Error: /,''))}</p>}
    <div className="embedded-browser-surface" ref={surface} aria-label={t('Browser page')}>
      {assistant?<AssistantBrowserPreview/>:!hasPage?<div className="browser-start-page">
        <Globe size={34} strokeWidth={1.3}/><h2>{t('Open a page')}</h2><p>{t('Enter a website address, or open an HTML file from your conversation.')}</p>
        <div className="browser-start-tools"><button onClick={()=>onTool('terminal')}><Terminal size={18}/>{t('Terminal')}</button><button onClick={()=>onTool('chat')}><MessageCircle size={18}/>{t('Side chat')}</button></div>
        <button className="browser-start-link" onClick={()=>{setAddress('https://www.dlowapi.me');editing.current=true;input.current?.focus();}}>dlowapi.me <ArrowUpRight size={13}/></button>
      </div>:null}
    </div>
  </section>;
}

function AssistantBrowserPreview(){
  const {t}=useTranslation();
  const [page,setPage]=useState<{image:string;title:string}|null>(null);
  const [error,setError]=useState('');
  useEffect(()=>{let disposed=false;const update=async()=>{try{const next=await command<typeof page>('browser_preview',{source:'assistant'});if(!disposed){setPage(next);setError('');}}catch(error){if(!disposed)setError(String(error));}};void update();const timer=setInterval(()=>void update(),2000);return()=>{disposed=true;clearInterval(timer);};},[]);
  return <div className="assistant-browser-preview">{page?<button className="browser-preview" onClick={()=>void command('show_browser',{source:'assistant'}).catch(error=>setError(String(error)))}><img src={'data:image/jpeg;base64,'+page.image} alt={page.title}/><span>{t('Open interactive window')} <ArrowUpRight size={14}/></span></button>:<div className="browser-panel-empty"><Eye size={30}/><h2>{t('Your assistant’s browser')}</h2><p>{t('Ask your assistant to open a website. The same page will appear here as it works.')}</p></div>}{error&&<p role="alert" className="browser-error">{error}</p>}</div>;
}
