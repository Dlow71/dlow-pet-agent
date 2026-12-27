import { DocxEditor, type DocxEditorRef } from '@betteroffice/docx-react';
import { preloadDocxEngine, retainPreloadedResidentEngineWorker } from '@betteroffice/docx/yrs';
import '@betteroffice/docx-react/styles.css';
import chinese from '@betteroffice/docx-i18n/zh-CN';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpenText, MoveHorizontal } from 'lucide-react';
import { visibleParagraph } from './reader-selection';
import { WordPageNumber } from './word-page-number';
import { select, type EditorProps } from './document';

// The pinned SDK keeps a spare worker for a minute by default. Release
// it on navigation or a slow/failed open. Once DocxEditor has claimed
// the worker, the SDK's release function no longer affects that editor.
export function prepareLayout(signal: AbortSignal) {
  if (signal.aborted) return;
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const pending = preloadDocxEngine();
  const release = retainPreloadedResidentEngineWorker();
  lifetime.addEventListener('abort', release, { once: true });
  void pending.catch(release);
}

export default function WordView({
  bytes,
  zh,
  ready,
  change,
  save,
  fail,
  showFeedback,
  readText,
}: EditorProps) {
  const partial = useRef(false);
  const { t } = useTranslation();
  const frame = useRef<HTMLDivElement>(null);
  const navigation = useRef(0);
  // The SDK also requests its sidebar at the end of loading or when a
  // programmatic selection lands on a revision. Only follow user gestures.
  const intent = useRef(0);
  const gesture = () => {
    cancelAnimationFrame(intent.current);
    intent.current = requestAnimationFrame(() => {
      intent.current = 0;
    });
  };
  useLayoutEffect(() => () => cancelAnimationFrame(intent.current), []);
  const [editor, setEditor] = useState<DocxEditorRef>();
  useLayoutEffect(() => {
    const host = frame.current;
    if (editor || !host) return;
    // The first page mounts an auto-focused input. A reader can already
    // be typing in the review rail at this point. Block the automatic focus
    // before it blurs that field (and possibly commits an IME composition).
    const owner = host.ownerDocument;
    const protectFocus = () => {
      const active = owner.activeElement;
      host.inert = !!active && !active.contains(host) && !host.contains(active);
    };
    protectFocus();
    owner.addEventListener('focusin', protectFocus, true);
    return () => {
      owner.removeEventListener('focusin', protectFocus, true);
      host.inert = false;
    };
  }, [editor]);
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
    <div
      ref={frame}
      className="os-word"
      onPointerDownCapture={() => {
        navigation.current++;
        gesture();
      }}
      onWheelCapture={() => {
        navigation.current++;
      }}
      onKeyDownCapture={() => {
        navigation.current++;
        gesture();
      }}
      onClickCapture={(event) => {
        gesture();
        const mark =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>('[data-comment-id]')
            : null;
        if (mark?.dataset.commentId) showFeedback?.('c-' + mark.dataset.commentId);
      }}
    >
      <DocxEditor
        documentBuffer={bytes}
        i18n={zh ? chinese : undefined}
        fontSource="bundled"
        author="Waven"
        commentsSidebarOpen={false}
        onCommentsSidebarOpenChange={(open) => {
          if (open && intent.current && !frame.current?.closest('[inert]')) showFeedback?.();
        }}
        showFileOpen={false}
        showHelpMenu={false}
        showOutlineButton={outline}
        showOutline={outline ? undefined : false}
        renderTitleBarRight={() => (
          <div className="os-word-modes">
            {editor && <WordPageNumber editor={editor} frame={frame} />}
            {readText && (
              <button
                className="os-read-text"
                type="button"
                disabled={!editor}
                onMouseDown={(event) => event.preventDefault()}
                title={t('Reading view')}
                aria-label={t('Reading view')}
                onClick={() => {
                  const area = frame.current?.querySelector<HTMLElement>(
                    '.docx-editor__scroll-container',
                  );
                  // The canvas mirror's paragraph containers start at the
                  // page origin and have no height. Only their runs expose
                  // the position of the ink, including in multi-page tables.
                  const selector = '[data-para-id],.layout-paragraph[data-block-id]';
                  const run = visibleParagraph(area ?? null, ':is(' + selector + ') .layout-run');
                  const paragraph =
                    run?.closest<HTMLElement>(selector) ?? visibleParagraph(area ?? null, selector);
                  readText(paragraph?.dataset.paraId ?? paragraph?.dataset.blockId);
                }}
              >
                <BookOpenText size={16} />
                <span>{t('Reading view')}</span>
              </button>
            )}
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
          </div>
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
            async reveal({ at, commentRanges }, comment, pictureParagraph) {
              if (at.kind !== 'docx') throw new Error('Cannot locate selection');
              const serial = ++navigation.current;
              const current = () => serial === navigation.current && !!frame.current;
              if (!api.getTotalPages()) await api.whenLayoutComplete({ timeoutMs: 45000 });
              if (!current()) return;
              const id = comment && /^c-\d+$/.test(comment) ? comment.slice(2) : undefined;
              const exact = id ? commentRanges?.find((x) => x.ids.includes(id)) : undefined;
              const pos = (offset: number) => ({ paraId: at.paragraph, offset });
              // A known, checked range can be selected directly. Looking up a
              // comment by ID may require resolving every range in a large file.
              let found =
                exact &&
                (await api.scrollToRange({
                  story: at.story,
                  view: 'accepted',
                  start: pos(exact.offset),
                  end: pos(exact.offset + exact.length),
                }));
              if (!current()) return;
              if (!found && id) found = await api.scrollToComment(Number(id));
              if (!current()) return;
              if (!found)
                found = await api.scrollToParagraph(at.paragraph, {
                  highlight: { durationMs: 1400 },
                });
              if (!current()) return;
              if (!found) throw new Error('Cannot locate selection');
              // Worker navigation resolves independently of page virtualization.
              // Wait for a real, painted fragment and check it against the viewport.
              // Large comment sets can take several seconds to paint an off-screen
              // page even after pagination. Avoid walking the DOM on every frame.
              const until = performance.now() + 45000;
              let interval = 16;
              let positionedPicture = false;
              while (current() && performance.now() < until) {
                await new Promise<void>((resolve) => setTimeout(resolve, interval));
                interval = Math.min(150, interval * 2);
                if (!current()) return;
                const viewport = frame.current?.querySelector<HTMLElement>(
                  '.docx-editor__scroll-container',
                );
                if (!viewport) continue;
                // Synthetic paragraph IDs in files without w14:paraId are
                // published on the page mirror as data-block-id. They are
                // story-qualified, including in cells and content controls.
                const key = CSS.escape(at.paragraph);
                const root = viewport.querySelector<HTMLElement>(
                  `[data-para-id="${key}"],.layout-paragraph[data-block-id="${key}"]`,
                );
                const mark = id
                  ? root?.querySelector<HTMLElement>(
                      '[data-comment-id="' + CSS.escape(id) + '"][data-deco="comment-range"]',
                    )
                  : null;
                const line =
                  mark ?? root?.querySelector<HTMLElement>('.layout-run,[data-doc-start]');
                if (!line) continue;
                const box = viewport.getBoundingClientRect(),
                  rect = line.getBoundingClientRect();
                if (rect.height <= 0 || box.height <= 0) continue;
                if (pictureParagraph && !positionedPicture) {
                  const figure = CSS.escape(pictureParagraph);
                  const pic = viewport
                    .querySelector<HTMLElement>(
                      `:is([data-para-id="${figure}"],.layout-paragraph[data-block-id="${figure}"]) .layout-run-image`,
                    )
                    ?.getBoundingClientRect();
                  // The mirrored paragraph has no height. Only include a
                  // nearby painted image if the selected ink stays visible.
                  if (pic && pic.height > 0 && pic.bottom <= rect.top + 2) {
                    const spare = box.height - (rect.bottom - pic.top);
                    if (spare >= 4 && (pic.top < box.top || rect.bottom > box.bottom)) {
                      positionedPicture = true;
                      viewport.scrollTop += pic.top - box.top - Math.min(54, spare / 3);
                      continue;
                    }
                  }
                }
                if (rect.bottom <= box.top || rect.top >= box.bottom) {
                  viewport.scrollTop += rect.top - box.top - box.height / 2 + rect.height / 2;
                  continue;
                }
                if (rect.left >= box.right || rect.right <= box.left) {
                  viewport.scrollLeft += rect.left - box.left - box.width / 2;
                  continue;
                }
                return;
              }
              if (current()) throw new Error('Cannot locate selection');
            },
          });
        }}
      />
    </div>
  );
}
