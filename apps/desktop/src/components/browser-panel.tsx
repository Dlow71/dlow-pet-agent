import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, ExternalLink, Globe, LoaderCircle, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { command, native, webWorkbench } from '../host';

type BrowserPage = { url: string; title: string; image: string; width?: number; height?: number };

export function BrowserPanel({sessionId, revision}: {sessionId: string; revision: number}) {
  const { t } = useTranslation();
  const [page, setPage] = useState<BrowserPage | null>(null);
  const [source, setSource] = useState<'user' | 'assistant'>('user');
  const [address, setAddress] = useState('');
  const [error, setError] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [pending, setPending] = useState(false);
  const editing = useRef(false);
  const lastRemoteUrl = useRef('');
  const mounted = useRef(true);
  const current = useRef(source);
  const surface = useRef<HTMLDivElement>(null);
  const keyboard = useRef<HTMLTextAreaElement>(null);
  const actions = useRef(Promise.resolve());
  current.current = source;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setSource('user'); }, [revision]);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    setPage(null);
    setAddress('');
    lastRemoteUrl.current = '';
    setError('');
    setPreviewError('');
    const refresh = async () => {
      if (disposed) return;
      if (!document.hidden) {
        try {
          const next = await command<BrowserPage | null>('browser_preview', {source});
          if (!disposed) {
            setPage(next);
            setPreviewError('');
            if (!editing.current && next?.url && next.url !== lastRemoteUrl.current) {
              setAddress(next.url);
              lastRemoteUrl.current = next.url;
            }
          }
        } catch (error) {
          if (!disposed) setPreviewError(String(error instanceof Error ? error.message : error));
        }
      }
      if (!disposed) timer = setTimeout(refresh, 1600);
    };
    if (native || webWorkbench) void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  }, [source, revision]);

  const interact = (input: Record<string, unknown>) => {
    if (source !== 'user') return;
    actions.current = actions.current.then(async () => {
      const next = await command<BrowserPage>('browser_interact', {input});
      if (mounted.current && current.current === 'user') {
        setPage(next);
        if (next?.url && !editing.current) setAddress(next.url);
      }
    }).catch(error => { if (mounted.current) setError(String(error)); });
  };
  const hasPage = !!page;
  useEffect(() => {
    const element = surface.current;
    if (!element || source !== 'user' || !hasPage) return;
    const resize = new ResizeObserver(() => {
      const width=Math.max(320,Math.min(1920,Math.round(element.clientWidth)));
      const height=Math.max(240,Math.min(1600,Math.round(element.clientHeight)));
      interact({action:'resize',width,height});
    });
    resize.observe(element);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
      interact({action:'scroll',x:Math.max(-2000,Math.min(2000,event.deltaX*unit)),y:Math.max(-2000,Math.min(2000,event.deltaY*unit))});
    };
    element.addEventListener('wheel',wheel,{passive:false});
    return () => {resize.disconnect();element.removeEventListener('wheel',wheel);};
  }, [source, hasPage]);

  const perform = async (action: 'open' | 'external' | 'show') => {
    if (pending) return;
    const startedSource = source;
    setPending(true);
    setError('');
    try {
      if (action === 'show') await command('show_browser', {source});
      else {
        const href = /^[\w.-]+\.[a-z]{2,}(?:[/?#]|$)/i.test(address) && !/\.(?:html?|pdf|md|txt|json|svg)$/i.test(address)
          ? `https://${address}` : address;
        const result = await command<{kind: string; page?: BrowserPage}>('open_chat_link', {
          sessionId, href, external: action === 'external',
        });
        if (mounted.current && result.page) {
          setSource('user');
          setPage(result.page);
          setAddress(result.page.url);
        }
      }
    } catch (error) {
      if (mounted.current && current.current === startedSource)
        setError(String(error instanceof Error ? error.message : error));
    } finally { if (mounted.current) setPending(false); }
  };

  return (
    <section className="browser-panel" aria-label={t('Browser')}>
      <div className="browser-sources" aria-label={t('Browser source')}>
        <button className={source === 'user' ? 'active' : ''} aria-pressed={source === 'user'} onClick={() => setSource('user')}>{t('My browser')}</button>
        <button className={source === 'assistant' ? 'active' : ''} aria-pressed={source === 'assistant'} onClick={() => setSource('assistant')}>{t('Assistant browser')}</button>
      </div>
      <form className="browser-address" onSubmit={event => {event.preventDefault(); void perform(source === 'assistant' ? 'show' : 'open');}}>
        <Globe size={14}/>
        <input aria-label={t('Website or document address')} placeholder="https://example.com" value={address}
          readOnly={source === 'assistant'} spellCheck={false} autoCapitalize="off" autoCorrect="off"
          onFocus={() => {editing.current = true;}} onBlur={() => {editing.current = false;}}
          onChange={event => setAddress(event.target.value)}/>
        <button className="icon-button" type="submit" disabled={pending || (!address && source === 'user')} aria-label={t('Open browser window')} title={t('Open browser window')}>
          {pending ? <LoaderCircle size={16} className="browser-loading"/> : <ArrowUpRight size={17}/>}
        </button>
        <button className="icon-button" type="button" disabled={pending || !address} onClick={() => {void perform('external');}} aria-label={t('Open in system browser')} title={t('Open in system browser')}><ExternalLink size={15}/></button>
      </form>
      {source === 'user' && page && <div className="browser-history">
        <button className="icon-button" aria-label={t('Back')} onClick={()=>interact({action:'back'})}><ArrowLeft size={15}/></button>
        <button className="icon-button" aria-label={t('Forward')} onClick={()=>interact({action:'forward'})}><ArrowRight size={15}/></button>
        <button className="icon-button" aria-label={t('Reload page')} onClick={()=>interact({action:'reload'})}><RefreshCw size={14}/></button>
        <span>{page.title}</span>
      </div>}
      {(error || previewError) && <p className="browser-error" role="alert">{t(error || previewError)}</p>}
      {page ? (
        <>
          {source === 'user' ? <div className="browser-interactive" ref={surface} role="application" aria-label={t('Browser page')}
            onKeyDown={event=>{
              if (event.nativeEvent.isComposing) return;
              if (event.key==='Tab' && event.shiftKey) return;
              if ((event.ctrlKey || event.metaKey) && ['v','c','x'].includes(event.key.toLowerCase())) return;
              if (event.key==='Escape') { keyboard.current?.blur(); return; }
              if (['Control','Meta','Alt','Shift','Process','Unidentified'].includes(event.key)) return;
              if (event.key.length===1 && !event.ctrlKey && !event.metaKey && !event.altKey) return;
              if (!/^(Enter|Tab|Backspace|Delete|ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown|[a-z])$/.test(event.key)) return;
              event.preventDefault();
              interact({action:'key',key:[event.ctrlKey?'Control':'',event.metaKey?'Meta':'',event.altKey?'Alt':'',event.shiftKey?'Shift':'',event.key].filter(Boolean).join('+')});
            }} onPaste={event=>{event.preventDefault();interact({action:'text',text:event.clipboardData.getData('text/plain').slice(0,10000)});}}
            >
            <textarea ref={keyboard} className="browser-keyboard" aria-label={t('Browser text input')} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
              onInput={event=>{if((event.nativeEvent as InputEvent).isComposing)return;const text=event.currentTarget.value;if(text)interact({action:'text',text:text.slice(0,10000)});event.currentTarget.value='';}}
              onCompositionEnd={event=>{if(event.data)interact({action:'text',text:event.data});event.currentTarget.value='';}}/>
            <img src={'data:image/jpeg;base64,'+page.image} alt={page.title || t('Browser')} draggable={false}
              onClick={event=>{keyboard.current?.focus();const box=event.currentTarget.getBoundingClientRect();interact({action:'click',x:(event.clientX-box.left)/box.width,y:(event.clientY-box.top)/box.height});}}/>
          </div> : <button className="browser-preview" onClick={() => {void perform('show');}} disabled={pending} title={t('Open interactive window')} aria-label={t('Open interactive window')}>
            <img src={'data:image/jpeg;base64,' + page.image} alt={page.title || t('Browser')}/>
            <span><ArrowUpRight size={14}/>{t('Open interactive window')}</span>
          </button>}
          <p>{t(source === 'user' ? 'Click to browse, scroll or type. Shift+Tab leaves the page.' : 'Click the preview to interact in the browser window.')}</p>
        </>
      ) : (
        <div className="browser-panel-empty">
          <Globe size={30}/>
          <h2>{t(source === 'user' ? 'Open a page' : 'Your assistant’s browser')}</h2>
          <p>{t(source === 'user'
            ? 'Enter a website address, or open an HTML file from your conversation.'
            : 'Ask your assistant to open a website. The same page will appear here as it works.')}</p>
        </div>
      )}
    </section>
  );
}
