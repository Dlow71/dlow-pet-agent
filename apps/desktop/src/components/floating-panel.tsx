import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { autoUpdate, flip, offset, shift, size, useFloating } from '@floating-ui/react-dom';

type PanelProps = {
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
  label: string;
  width?: number;
  above?: boolean;
  align?: 'start' | 'end';
  className?: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  additionalInsideRef?: RefObject<HTMLElement | null>;
  gap?: number;
  closeOnEscape?: boolean;
  boundary?: Element | null;
};

function reducedMotion() {
  return (
    document.documentElement.dataset.reducedMotion === 'true' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function FloatingPanel(props: PanelProps) {
  const [present, setPresent] = useState(props.open);
  useEffect(() => {
    if (props.open) {
      setPresent(true);
      return;
    }
    if (!present) return;
    if (reducedMotion()) {
      setPresent(false);
      return;
    }
    const timer = setTimeout(() => setPresent(false), 90);
    return () => clearTimeout(timer);
  }, [props.open, present]);
  // Closed pickers do not need observers or Floating UI middleware on each keystroke.
  return props.open || present ? <PositionedPanel {...props} /> : null;
}

function PositionedPanel({
  open,
  anchor,
  onClose,
  children,
  label,
  width = 280,
  above = false,
  align = 'end',
  className = '',
  side,
  additionalInsideRef,
  gap = 8,
  closeOnEscape = true,
  boundary,
}: PanelProps) {
  const { refs, elements, floatingStyles, placement, isPositioned, update } = useFloating({
    open,
    elements: { reference: anchor.current },
    placement: `${side ?? (above ? 'top' : 'bottom')}-${align}`,
    strategy: 'fixed',
    middleware: [
      offset(gap),
      flip({ padding: 12, boundary: boundary ?? undefined }),
      shift({
        padding: 12,
        boundary: boundary ?? undefined,
        crossAxis: side === 'left' || side === 'right',
      }),
      size({
        padding: 12,
        boundary: boundary ?? undefined,
        apply({ availableHeight, elements }) {
          elements.floating.style.maxHeight = `${Math.max(0, availableHeight)}px`;
        },
      }),
    ],
  });
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    if (!open || !elements.reference || !elements.floating) return;
    return autoUpdate(elements.reference, elements.floating, update);
  }, [open, elements.reference, elements.floating, update]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (
        !refs.floating.current?.contains(event.target as Node) &&
        !anchor.current?.contains(event.target as Node) &&
        !additionalInsideRef?.current?.contains(event.target as Node)
      )
        close.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && closeOnEscape) {
        event.preventDefault();
        event.stopPropagation();
        close.current();
        anchor.current?.focus();
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', key, true);
    };
  }, [open, anchor, refs.floating, closeOnEscape, additionalInsideRef]);
  return createPortal(
    <div
      ref={refs.setFloating}
      className={`floating-panel-positioner ${className}`}
      aria-label={label}
      aria-hidden={!open}
      inert={!open}
      style={{
        ...floatingStyles,
        width,
        maxWidth: 'calc(100vw - 24px)',
        visibility: open && !isPositioned ? 'hidden' : undefined,
      }}
    >
      <div
        className="floating-panel"
        data-state={open ? 'open' : 'closed'}
        data-side={placement.split('-')[0]}
      >
        {children}
      </div>
    </div>,
    anchor.current?.closest('dialog') ?? document.body,
  );
}

export function Modal({
  open,
  onClose,
  label,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open) {
      if (!element.open) {
        lastFocus.current = document.activeElement as HTMLElement;
        element.showModal();
      }
      return;
    }
    if (!element.open) return;
    const close = () => {
      element.close();
      if (lastFocus.current?.isConnected) lastFocus.current.focus();
    };
    if (reducedMotion()) return close();
    const timer = setTimeout(close, 90);
    return () => clearTimeout(timer);
  }, [open]);
  return createPortal(
    <dialog
      className="app-dialog"
      ref={dialog}
      aria-label={label}
      data-state={open ? 'open' : 'closed'}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom
        )
          onClose();
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}
