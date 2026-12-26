import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minimize2 } from 'lucide-react';

const minimumChatWidth = 400;
const minimumPanelWidth = 360;

export function ResizableSidePanel({ header, children }: { header: ReactNode; children: ReactNode }) {
  const { t } = useTranslation();
  const panel = useRef<HTMLElement>(null);
  const separator = useRef<HTMLDivElement>(null);
  const drag = useRef<{ origin: number; width: number; max: number } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState<number>();

  // The CSS limit also applies when a previously wide panel is restored in a smaller window.
  useEffect(() => {
    const element = panel.current!;
    const parent = element.parentElement!;
    const handle = separator.current!;
    const observer = new ResizeObserver(() => {
      const max = Math.max(0, parent.clientWidth - minimumChatWidth);
      handle.setAttribute('aria-valuemax', String(max));
      handle.setAttribute('aria-valuemin', String(Math.min(minimumPanelWidth, max)));
      handle.setAttribute('aria-valuenow', String(element.offsetWidth));
    });
    observer.observe(element);
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);

  const change = (next: number, max: number) => setWidth(Math.min(max, Math.max(minimumPanelWidth, next)));
  return (
    <aside
      ref={panel}
      className={'workbench-side-panel' + (expanded ? ' side-panel-expanded' : '')}
      aria-label={t('Side panel')}
      style={width && !expanded ? { width } : undefined}
    >
      <div
        ref={separator}
        className="side-panel-resize"
        role="separator"
        aria-label={t('Resize side panel')}
        aria-orientation="vertical"
        tabIndex={0}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return;
          event.preventDefault();
          if (event.key === 'Home') return setWidth(undefined);
          const element = panel.current!;
          change(element.offsetWidth + (event.key === 'ArrowLeft' ? 32 : -32),
            element.parentElement!.clientWidth - minimumChatWidth);
        }}
        onDoubleClick={() => setWidth(undefined)}
        onPointerDown={event => {
          if (event.button !== 0 || expanded) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          const element = panel.current!;
          drag.current = {
            origin: event.clientX,
            width: element.offsetWidth,
            max: element.parentElement!.clientWidth - minimumChatWidth,
          };
        }}
        onPointerMove={event => {
          const start = drag.current;
          if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          change(start.width + start.origin - event.clientX, start.max);
        }}
        onLostPointerCapture={() => { drag.current = null; }}
      />
      <header role="tablist" aria-label={t('Side panel')}>
        {header}
        <button
          className="icon-button side-panel-expand"
          title={t(expanded ? 'Restore side panel' : 'Expand side panel')}
          aria-label={t(expanded ? 'Restore side panel' : 'Expand side panel')}
          onClick={() => setExpanded(value => !value)}
        >
          {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
      </header>
      {children}
    </aside>
  );
}
