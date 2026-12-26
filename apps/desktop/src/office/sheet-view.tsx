import { XlsxEditor, defineXlsxPlugin, type XlsxPluginContext } from '@betteroffice/xlsx-react';
import chinese from '@betteroffice/xlsx-i18n/zh-CN';
import { useMemo, useRef } from 'react';
import { cellName, coordinate, select, type EditorProps } from './document';

export default function SheetView({ bytes, zh, ready, change, save, fail }: EditorProps) {
  const ref = useRef<XlsxPluginContext<null> | null>(null);
  const plugins = useMemo(() => {
    const observe = (ctx: XlsxPluginContext<null>) => {
      ref.current = ctx;
    };
    return [
      defineXlsxPlugin({
        id: 'waven-cells',
        createState: () => null,
        initialize: observe,
        onEvent: observe,
      }),
    ];
  }, []);
  return (
    <XlsxEditor
      file={bytes}
      plugins={plugins}
      fontSource="bundled"
      i18n={zh ? chinese : undefined}
      onError={fail}
      onDocumentChange={change}
      downloadOnSave={false}
      onSaveRequest={() => {
        save();
        return false;
      }}
      onReady={(api) => {
        let mounted = true;
        void api
          .whenHydrated()
          .then(() => {
            if (!mounted) return;
            ready({
              save: () => api.save(),
              async capture(index) {
                await api.version();
                const selection = ref.current?.snapshot.selection;
                if (!selection?.cells || selection.chartId) return [];
                const { anchor, focus } = selection.cells;
                const width = Math.abs(focus.col - anchor.col) + 1,
                  height = Math.abs(focus.row - anchor.row) + 1;
                if (width * height > 80) throw new Error('Selection too large');
                const keys = new Set<string>();
                for (let y = 0; y < height; y++)
                  for (let x = 0; x < width; x++)
                    keys.add(
                      selection.sheetIndex +
                        '!' +
                        cellName(
                          Math.min(anchor.row, focus.row) + y,
                          Math.min(anchor.col, focus.col) + x,
                        ),
                    );
                return index.filter((p) => keys.has(p.key) && p.text.trim()).map((p) => select(p));
              },
              async reveal({ at }) {
                if (at.kind !== 'xlsx' || !ref.current) throw new Error('Cannot locate selection');
                const pos = coordinate(at.cell);
                await ref.current.run(async (ctx) => {
                  const selected = await ctx.navigation.selectCells(
                    { sheetId: at.sheet, selection: { anchor: pos, focus: pos } },
                    { expectVersion: ctx.snapshot.version },
                  );
                  if (!selected.ok) throw new Error('Cannot locate selection');
                });
              },
            });
          })
          .catch(() => {
            if (mounted) fail();
          });
        return () => {
          mounted = false;
        };
      }}
    />
  );
}
