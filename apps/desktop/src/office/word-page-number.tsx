import type { DocxEditorRef } from '@betteroffice/docx-react';
import { useLayoutEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

// Keep page changes local to the title bar. A scroll must never re-render
// the document, issue a fresh layout request or rewrite a page being typed.
export function WordPageNumber({
  editor,
  frame,
}: {
  editor: DocxEditorRef;
  frame: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  const [{ page, count }, show] = useState({ page: 1, count: 0 });
  const [draft, edit] = useState<string>();
  useLayoutEffect(() => {
    const area = frame.current?.querySelector<HTMLElement>('.docx-editor__scroll-container');
    const pages = area?.querySelector<HTMLElement>('[data-docx-pages-host]');
    if (!area || !pages) return;
    let pending = 0;
    const read = () => {
      pending = 0;
      const count = editor.getTotalPages(),
        page = editor.getCurrentPage();
      if (count && page > 0 && page <= count)
        show((last) => (last.page === page && last.count === count ? last : { page, count }));
    };
    const schedule = () => {
      if (!pending) pending = requestAnimationFrame(read);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(area);
    resize.observe(pages);
    area.addEventListener('scroll', schedule, { passive: true });
    schedule();
    return () => {
      cancelAnimationFrame(pending);
      resize.disconnect();
      area.removeEventListener('scroll', schedule);
    };
  }, [editor, frame]);
  if (count < 2) return null;
  const target = Number(draft);
  const valid = draft !== undefined && /^\d+$/.test(draft) && target >= 1 && target <= count;
  const label = t('Go to page (1–{{count}}), then press Enter', { count });
  return (
    <label className="os-page-step" title={label}>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        aria-label={label}
        aria-invalid={draft !== undefined && !valid}
        value={draft ?? String(page)}
        style={{ width: Math.max(2, String(count).length) + 1.4 + 'ch' }}
        onFocus={(e) => {
          edit(String(page));
          e.currentTarget.select();
        }}
        onClick={(e) => {
          if (e.currentTarget.value === String(page)) e.currentTarget.select();
        }}
        onBlur={() => edit(undefined)}
        onChange={(e) => edit(e.currentTarget.value.normalize('NFKC'))}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (!valid) {
              e.currentTarget.select();
              return;
            }
            e.currentTarget.blur();
            editor.scrollToPage(target);
          }
        }}
      />
      <span aria-hidden="true">/ {count}</span>
    </label>
  );
}
