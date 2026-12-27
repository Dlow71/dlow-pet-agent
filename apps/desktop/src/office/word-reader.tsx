import { useLayoutEffect, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Minus, Plus, X, PencilLine, BookOpen } from 'lucide-react';
import { select, type Piece, type Slice } from './document';
import { heading } from './research';
import { pictureParagraph, ReaderPicture, useReaderPictures } from './reader-pictures';
import { useTextPage } from './text-view';
import { readerSelection, visibleParagraph } from './reader-selection';
import './word-reader.css';

type Props = {
  paper: Uint8Array;
  pieces: Piece[];
  target?: { key: string; changed?: { offset: number; text: string } };
  size: number;
  setSize: (size: number) => void;
  exit: (piece?: Piece) => void;
  add: (passages: Slice[], focus: boolean) => Slice[] | void;
  report: (error: unknown) => void;
  disabled: boolean;
  following?: boolean;
};

export function WordReader({
  paper,
  pieces,
  target,
  size,
  setSize,
  exit,
  add,
  report,
  disabled,
  following = false,
}: Props) {
  const { t } = useTranslation();
  const { area, page, block, pager } = useTextPage(pieces, target);
  const images = useReaderPictures(paper, page, area);
  const [selected, setSelected] = useState<Slice[]>([]);
  const pendingScroll = useRef<{ node: HTMLElement; offset: number } | undefined>(undefined);
  const chosen = new Set(selected.map((s) => s.key));
  const editable = selected.filter((s) => s.editable).length;

  useLayoutEffect(() => {
    setSelected([]);
    // A reply follows the mark without stealing the caret from the draft.
    if (!following) area.current?.focus({ preventScroll: true });
  }, [pieces, page, target, following]);
  // Highlight without splitting or rewriting the text nodes. This keeps
  // native selection, copy, and UTF-16 offsets stable even without focus.
  useLayoutEffect(() => {
    if (!area.current || !CSS.highlights) return;
    const name = following
      ? 'office-reader-quote'
      : selected.length
        ? 'office-reader-selection'
        : 'office-reader-applied';
    const marks = selected.length
      ? selected
      : target?.changed
        ? [{ key: target.key, ...target.changed }]
        : [];
    if (!marks.length) return;
    const byKey = new Map(marks.map((mark) => [mark.key, mark]));
    const highlight = new Highlight();
    for (const node of area.current.querySelectorAll<HTMLElement>('[data-text-index]')) {
      const mark = byKey.get(pieces[Number(node.dataset.textIndex)]?.key);
      const text = node.firstChild;
      if (
        !mark?.text ||
        !(text instanceof Text) ||
        text.data.slice(mark.offset, mark.offset + mark.text.length) !== mark.text
      )
        continue;
      const range = document.createRange();
      range.setStart(text, mark.offset);
      range.setEnd(text, mark.offset + mark.text.length);
      highlight.add(range);
    }
    CSS.highlights.set(name, highlight);
    return () => {
      if (CSS.highlights.get(name) === highlight) CSS.highlights.delete(name);
    };
  }, [selected, pieces, target, page, following]);
  // Increasing the font in the middle of a chapter should not throw the
  // reader several paragraphs away from their place.
  useLayoutEffect(() => {
    const pin = pendingScroll.current;
    if (pin?.node.isConnected && area.current)
      area.current.scrollTop += pin.node.getBoundingClientRect().top - pin.offset;
    pendingScroll.current = undefined;
  }, [size]);
  function current() {
    const view = area.current;
    // useTextPage centers the requested passage. The first visible line
    // may still belong to the previous chapter. Keep the requested anchor
    // while it remains on screen and follow the reader after they scroll.
    const anchor = view?.querySelector<HTMLElement>('[data-current=true] [data-text-index]');
    if (view && anchor) {
      const box = view.getBoundingClientRect(),
        rect = anchor.getBoundingClientRect();
      if (rect.top < box.bottom && rect.bottom > box.top) return anchor;
    }
    return visibleParagraph(view, '[data-text-index]');
  }
  function resize(change: number) {
    const node = current();
    if (node) pendingScroll.current = { node, offset: node.getBoundingClientRect().top };
    setSize(size + change);
  }
  function back() {
    const passage = selected[0] && pieces.find((p) => p.key === selected[0].key);
    exit(passage ?? pieces[Number(current()?.dataset.textIndex)]);
  }
  function clear() {
    const selection = window.getSelection();
    if (selection && area.current?.contains(selection.anchorNode)) selection.removeAllRanges();
    setSelected([]);
  }
  function capture() {
    if (!area.current || disabled || following) return;
    try {
      setSelected(readerSelection(area.current, pieces));
    } catch (error) {
      clear();
      report(error);
    }
  }
  function submit(edit: boolean) {
    if (disabled || !selected.length) return;
    if (
      add(
        selected.map((s) => ({ ...s, editable: edit && s.editable })),
        true,
      )
    )
      clear();
  }
  const iconButton = (label: string, Icon: typeof Minus, onClick: () => void, locked = false) => (
    <button type="button" title={label} aria-label={label} disabled={locked} onClick={onClick}>
      <Icon size={15} />
    </button>
  );

  return (
    <section
      className="os-reader"
      aria-label={t('Reading view')}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return;
        e.stopPropagation();
        if (selected.length) clear();
        else back();
      }}
    >
      <div className="os-reader-bar">
        <button type="button" onClick={back}>
          <ArrowLeft size={15} />
          {t(following ? 'Show comment in layout' : 'Back to layout')}
        </button>
        <span className="os-space" />
        {iconButton(t('Smaller text'), Minus, () => resize(-2), size <= 15)}
        <output>{size}px</output>
        {iconButton(t('Larger text'), Plus, () => resize(2), size >= 25)}
      </div>
      <div
        className="os-reading"
        ref={area}
        tabIndex={0}
        style={{ fontSize: size }}
        onPointerUp={capture}
        onKeyUp={(e) => {
          if (e.key.startsWith('Arrow') || e.key === 'Shift') capture();
        }}
      >
        <div className="os-reader-body">
          {pager}
          {pieces.slice(page * block, (page + 1) * block).map((piece, i) => {
            if (!piece.text.trim()) return null;
            const paragraph = pictureParagraph(piece);
            if (paragraph)
              return (
                <ReaderPicture
                  key={piece.key}
                  paragraph={paragraph}
                  image={images?.get(paragraph)}
                  label={piece.label}
                  current={target?.key === piece.key}
                />
              );
            const active = chosen.has(piece.key);
            const whole = active && selected.length === 1 && selected[0].text === piece.text;
            const title = t('Select paragraph {{number}}', { number: page * block + i + 1 });
            return (
              <p
                key={piece.key}
                data-current={!selected.length && target?.key === piece.key}
                data-picked={active}
                data-heading={heading(piece)}
              >
                <button
                  className="os-read-number"
                  aria-label={title}
                  title={title}
                  aria-pressed={whole}
                  disabled={disabled || following}
                  onPointerUp={(e) => e.stopPropagation()}
                  onClick={() => {
                    clear();
                    if (!whole) setSelected([select(piece)]);
                  }}
                >
                  {piece.label}
                </button>
                <span data-text-index={page * block + i}>{piece.text}</span>
              </p>
            );
          })}
          {pager}
        </div>
      </div>
      {selected.length ? (
        <div className="os-reader-actions" onMouseDown={(e) => e.preventDefault()}>
          <button
            type="button"
            disabled={!editable || disabled}
            className="os-reader-edit"
            onClick={() => submit(true)}
          >
            <PencilLine size={14} />
            {t('Edit selection')}
            {selected.length > 1 ? ' · ' + editable : ''}
          </button>
          <button type="button" disabled={disabled} onClick={() => submit(false)}>
            <BookOpen size={14} />
            {t('Reference')}
            {selected.length > 1 ? ' · ' + selected.length : ''}
          </button>
          <span className="os-space" />
          {iconButton(t('Clear selection'), X, clear)}
        </div>
      ) : (
        <small className="os-reader-hint">
          {t(
            following
              ? target?.changed
                ? 'The marked text is highlighted. Scroll to read the surrounding paragraphs.'
                : 'Showing the marked paragraph. Check the original layout for the exact range.'
              : 'Select text or tap ¶ to review. Click a picture to enlarge it.',
          )}
        </small>
      )}
    </section>
  );
}
