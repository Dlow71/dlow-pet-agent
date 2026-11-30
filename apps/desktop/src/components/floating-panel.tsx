import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

export function FloatingPanel({
  open,
  anchor,
  onClose,
  children,
  label,
  width = 280,
  above = false,
}: {
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
  label: string;
  width?: number;
  above?: boolean;
}) {
  const [present, setPresent] = useState(open);
  const [position, setPosition] = useState({ left: 0, top: 0, width, maxHeight: 360 });
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    const timer = setTimeout(() => setPresent(false), 140);
    return () => clearTimeout(timer);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const w = Math.min(width, innerWidth - 24);
      const height = Math.min(panel.current?.scrollHeight || 260, innerHeight - 32);
      const up = above || (innerHeight - rect.bottom < height + 16 && rect.top > height);
      setPosition({
        left: Math.max(12, Math.min(innerWidth - w - 12, rect.right - w)),
        top: up ? Math.max(12, rect.top - height - 8) : Math.min(innerHeight - 40, rect.bottom + 8),
        width: w,
        maxHeight: up ? Math.min(height, rect.top - 20) : innerHeight - rect.bottom - 20,
      });
    };
    place();
    const frame = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    const dismiss = (event: PointerEvent) => {
      if (
        !panel.current?.contains(event.target as Node) &&
        !anchor.current?.contains(event.target as Node)
      )
        close.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close.current();
        anchor.current?.focus();
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', key, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', key, true);
    };
  }, [open, above, width, anchor]);
  if (!open && !present) return null;
  return createPortal(
    <div
      ref={panel}
      className="floating-panel"
      data-state={open ? 'open' : 'closed'}
      aria-label={label}
      aria-hidden={!open}
      inert={!open}
      style={position}
    >
      {children}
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
      lastFocus.current = document.activeElement as HTMLElement;
      if (!element.open) element.showModal();
      return;
    }
    const timer = setTimeout(() => {
      element.close();
      if (lastFocus.current?.isConnected) lastFocus.current.focus();
    }, 140);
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
