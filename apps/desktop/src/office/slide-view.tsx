import { PptxEditor, definePptxPlugin, type PptxPluginContext } from '@betteroffice/pptx-react';
import chinese from '@betteroffice/pptx-i18n/zh-CN';
import { useLayoutEffect, useRef, useMemo } from 'react';
import { select, type EditorProps } from './document';

export default function SlideView({ bytes, zh, ready, change, save, fail }: EditorProps) {
  const frame = useRef<HTMLDivElement>(null);
  // The SDK follows a newly selected slide, but the notes and toolbar can
  // squeeze it out of view when the window shrinks. Only compensate for
  // space just lost, so browsing away from the active slide stays possible.
  useLayoutEffect(() => {
    const host = frame.current!;
    let height = host.clientHeight;
    const observer = new ResizeObserver(() => {
      const lost = height - host.clientHeight;
      height = host.clientHeight;
      if (lost <= 0 || !height) return;
      const active = host.querySelector('aside > button[data-slide-id][aria-current="page"]');
      const strip = active?.parentElement;
      if (!active || !strip) return;
      const item = active.getBoundingClientRect();
      const view = strip.getBoundingClientRect();
      const clipped = item.bottom - view.bottom;
      if (clipped > 0 && clipped <= lost + 1 && view.height >= item.height)
        strip.scrollTop += clipped + Math.min(8, view.height - item.height);
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  const ref = useRef<PptxPluginContext<null> | null>(null);
  const plugins = useMemo(() => {
    const observe = (ctx: PptxPluginContext<null>) => {
      ref.current = ctx;
    };
    return [
      definePptxPlugin({
        id: 'waven-slides',
        createState: () => null,
        initialize: observe,
        onEvent: observe,
      }),
    ];
  }, []);
  return (
    <div ref={frame}>
      <PptxEditor
        file={bytes}
        plugins={plugins}
        hiddenToolbarCommands={['proposalsPanel']}
        fontSource="bundled"
        i18n={zh ? chinese : undefined}
        onDocumentChange={change}
        onError={fail}
        downloadOnSave={false}
        onSaveRequest={() => {
          save();
          return false;
        }}
        onReady={(api) =>
          ready({
            save: () => api.save(),
            async capture(index) {
              await api.whenHydrated();
              const hit = ref.current?.snapshot.selection;
              if (!hit) return [];
              const t = hit.target;
              return index.flatMap((piece) => {
                const a = piece.at;
                if (a.kind !== 'pptx' || a.page !== hit.slide) return [];
                if (t.kind === 'slide') return [select(piece)];
                if (a.shape !== t.shapeId) return [];
                if (t.kind === 'shape' || t.anchor === t.focus) return [select(piece)];
                if (a.story !== t.storyId) return [];
                const from = Math.max(0, Math.min(t.anchor, t.focus) - a.start);
                const end = Math.min(piece.text.length, Math.max(t.anchor, t.focus) - a.start);
                return end > from && piece.text.slice(from, end).trim()
                  ? [select(piece, from, end - from)]
                  : [];
              });
            },
            async reveal({ at, text }) {
              await api.whenHydrated();
              if (at.kind === 'speakerNote') {
                if (!(await api.goToSlideAsync(at.page)))
                  throw new Error('Cannot locate selection');
                return;
              }
              if (
                at.kind !== 'pptx' ||
                !(await api.selectText({
                  slide: at.page,
                  shapeId: at.shape,
                  storyId: at.story,
                  start: at.start,
                  end: at.start + text.length,
                }))
              )
                throw new Error('Cannot locate selection');
            },
          })
        }
      />
    </div>
  );
}
