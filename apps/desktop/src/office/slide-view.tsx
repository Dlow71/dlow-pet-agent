import { PptxEditor, definePptxPlugin, type PptxPluginContext } from '@betteroffice/pptx-react';
import chinese from '@betteroffice/pptx-i18n/zh-CN';
import { useRef, useMemo } from 'react';
import { select, type EditorProps } from './document';

export default function SlideView({ bytes, zh, ready, change, save, fail }: EditorProps) {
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
              if (!(await api.goToSlideAsync(at.page))) throw new Error('Cannot locate selection');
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
  );
}
