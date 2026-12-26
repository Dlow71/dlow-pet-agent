import { DocxEditor } from '@betteroffice/docx-react';
import '@betteroffice/docx-react/styles.css';
import chinese from '@betteroffice/docx-i18n/zh-CN';
import { useRef } from 'react';
import { select, type EditorProps } from './document';

export default function WordView({ bytes, zh, ready, change, save, fail }: EditorProps) {
  const partial = useRef(false);
  return (
    <DocxEditor
      documentBuffer={bytes}
      i18n={zh ? chinese : undefined}
      fontSource="bundled"
      author="Waven"
      showFileOpen={false}
      showHelpMenu={false}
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
      onReady={(api) =>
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
        })
      }
    />
  );
}
