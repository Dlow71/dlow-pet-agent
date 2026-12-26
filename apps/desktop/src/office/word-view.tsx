import { DocxEditor, type DocxEditorRef } from '@betteroffice/docx-react';
import '@betteroffice/docx-react/styles.css';
import chinese from '@betteroffice/docx-i18n/zh-CN';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MoveHorizontal } from 'lucide-react';
import { select, type EditorProps } from './document';

export default function WordView({ bytes, zh, ready, change, save, fail }: EditorProps) {
  const partial = useRef(false);
  const { t } = useTranslation();
  const frame = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<DocxEditorRef>();
  const [outline, setOutline] = useState(false);
  const fitWidth = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    // BetterOffice fits only on first paint. Observe its actual viewport and the
    // unscaled page stack so sidebar changes and landscape sections count too.
    const viewport = frame.current?.querySelector<HTMLElement>('.docx-editor__scroll-container');
    const pages = viewport?.querySelector<HTMLElement>('[data-docx-pages-host]');
    if (!editor || !viewport || !pages) return;
    let fitted = editor.getZoom();
    let scrollFrame = 0;
    const fit = (force = false) => {
      const width = viewport.clientWidth;
      const paper = pages.offsetWidth;
      if (!width || !paper) return;
      // The built-in outline reserves 64px on each side, otherwise 20px.
      setOutline(width >= paper + 128);
      const current = editor.getZoom();
      if (!force && current !== fitted) return;
      // Match the toolbar's integer percentages, without rounding up past the viewport.
      fitted = Math.min(100, Math.max(10, Math.floor(((width - 40) * 100) / paper))) / 100;
      if (current === fitted) return;
      const top = viewport.scrollTop * (fitted / current);
      editor.setZoom(fitted);
      cancelAnimationFrame(scrollFrame);
      scrollFrame = requestAnimationFrame(() => {
        viewport.scrollTop = top;
      });
    };
    fitWidth.current = () => fit(true);
    const resize = new ResizeObserver(() => fit());
    resize.observe(viewport);
    resize.observe(pages);
    fit();
    return () => {
      resize.disconnect();
      cancelAnimationFrame(scrollFrame);
    };
  }, [editor]);
  return (
    <div ref={frame} className="os-word">
      <DocxEditor
        documentBuffer={bytes}
        i18n={zh ? chinese : undefined}
        fontSource="bundled"
        author="Waven"
        showFileOpen={false}
        showHelpMenu={false}
        showOutlineButton={outline}
        showOutline={outline ? undefined : false}
        renderTitleBarRight={() => (
          <button
            className="os-fit"
            disabled={!editor}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => fitWidth.current()}
            title={t('Fit page width')}
            aria-label={t('Fit page width')}
          >
            <MoveHorizontal size={16} />
            <span>{t('Fit page width')}</span>
          </button>
        )}
        downloadOnSave={false}
        onDocumentChange={change}
        onSaveRequest={() => {
          save();
          return false;
        }}
        onError={(_, info) => {
          if (!info?.recoverable) fail();
        }}
        onSave={(_, detail) => {
          partial.current = !!(
            detail?.structureDropped?.length ||
            detail?.keptUnchanged?.structure ||
            detail?.keptUnchanged?.paragraphs.length
          );
        }}
        onReady={(api) => {
          setEditor(api);
          ready({
            async save() {
              partial.current = false;
              await api.flushPendingInput();
              const result = await api.save();
              if (!result || partial.current) throw new Error('Some edits could not be saved');
              return new Uint8Array(result);
            },
            async capture(index) {
              await api.flushPendingInput();
              const hit = await api.readSelectionInfo();
              if (!hit?.paraId) return [];
              const pieces = index.filter(
                (p) =>
                  p.at.kind === 'docx' &&
                  p.at.paragraph === hit.paraId &&
                  p.text === hit.paragraphText,
              );
              if (pieces.length !== 1) throw new Error('Select text in a single paragraph');
              const [piece] = pieces;
              if (!hit.selectedText) return [select(piece)];
              const range = select(piece, hit.before.length, hit.selectedText.length);
              if (range.text !== hit.selectedText)
                throw new Error('Select text in a single paragraph');
              return [range];
            },
            async reveal({ at }) {
              if (at.kind !== 'docx' || !(await api.scrollToParagraph(at.paragraph)))
                throw new Error('Cannot locate selection');
            },
          });
        }}
      />
    </div>
  );
}
