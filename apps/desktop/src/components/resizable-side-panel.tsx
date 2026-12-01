import {useRef,useState,type ReactNode} from 'react';
import {useTranslation} from 'react-i18next';
import {Maximize2,Minimize2} from 'lucide-react';

export function ResizableSidePanel({header,children}:{header:ReactNode;children:ReactNode}){
  const {t}=useTranslation();
  const panel=useRef<HTMLElement>(null);
  const [width,setWidth]=useState<number>();
  const [expanded,setExpanded]=useState(false);
  const [dragging,setDragging]=useState(false);
  const change=(next:number)=>{
    const parent=panel.current?.parentElement?.clientWidth ?? 1000;
    setWidth(Math.max(Math.min(360,parent*.5),Math.min(parent-280,next)));
  };
  return <aside ref={panel} className={'workbench-side-panel '+(expanded?'side-panel-expanded ':'')+(dragging?'side-panel-resizing':'')} aria-label={t('Side panel')} style={width&&!expanded?{width:`min(${width}px, calc(100% - 280px))`}:undefined}>
    <div className="side-panel-resize" role="separator" aria-label={t('Resize side panel')} aria-orientation="vertical" aria-valuenow={width??520} tabIndex={0}
      onKeyDown={event=>{if(['ArrowLeft','ArrowRight','Home'].includes(event.key)){event.preventDefault();if(event.key==='Home'){setWidth(undefined);return;}change((panel.current?.clientWidth??520)+(event.key==='ArrowLeft'?32:-32));}}}
      onDoubleClick={()=>setWidth(undefined)}
      onPointerDown={event=>{if(event.button!==0||expanded)return;event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);setDragging(true);}}
      onPointerMove={event=>{if(!event.currentTarget.hasPointerCapture(event.pointerId))return;const right=panel.current?.getBoundingClientRect().right??window.innerWidth;change(right-event.clientX);}}
      onPointerUp={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);setDragging(false);}}
      onLostPointerCapture={()=>setDragging(false)}/>
    <header role="tablist" aria-label={t('Side panel')}>{header}<button className="icon-button side-panel-expand" title={t(expanded?'Restore side panel':'Expand side panel')} aria-label={t(expanded?'Restore side panel':'Expand side panel')} onClick={()=>setExpanded(value=>!value)}>{expanded?<Minimize2 size={15}/>:<Maximize2 size={15}/>}</button></header>
    {children}
  </aside>;
}
