type Bounds = { x: number; y: number; width: number; height: number };
type Layout = { bounds: Bounds | null; visible: boolean; theme?: 'light' | 'dark' };

export function clippedBounds(
  rect: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>,
  width: number,
  height: number,
) {
  const x = Math.max(0, Math.round(rect.left));
  const y = Math.max(0, Math.round(rect.top));
  const w = Math.min(width, Math.round(rect.right)) - x;
  const h = Math.min(height, Math.round(rect.bottom)) - y;
  return w > 1 && h > 1 ? { x, y, width: w, height: h } : null;
}

// Native child views float above the DOM. Hide them before covering the slot
// with a dialog. ResizeObserver runs after layout and before the same paint.
export function followNativeSurface(
  element: HTMLElement,
  send: (layout: Layout) => Promise<void>,
  themed: boolean,
  report?: (error: unknown) => void,
) {
  let last = '';
  let frame = 0;
  let disposed = false;
  let revision = 0;
  let retried = false;
  function measure() {
    if (disposed) return;
    const blocked =
      document.hidden ||
      !!document.querySelector(
        'dialog[open], [role="dialog"][aria-modal="true"], .modal-backdrop, .session-sidebar-backdrop, .floating-panel-positioner:not([aria-hidden="true"])',
      );
    const bounds = blocked
      ? null
      : clippedBounds(element.getBoundingClientRect(), innerWidth, innerHeight);
    const args: Layout = { visible: !!bounds, bounds };
    if (themed) args.theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
    const current = JSON.stringify(args);
    if (current === last) return;
    last = current;
    const sent = ++revision;
    // Each layout is applied synchronously by the main process. Don't queue
    // old bounds behind a slow theme change or an earlier window size.
    void send(args)
      .then(() => {
        if (sent === revision) retried = false;
      })
      .catch((error) => {
        if (disposed || sent !== revision) return;
        // The OS can resize the window between measurement and IPC delivery.
        if (!retried && bounds) {
          retried = true;
          last = '';
          schedule();
        } else report?.(error);
      });
  }
  function schedule() {
    if (!frame && !disposed)
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
  }
  const size = new ResizeObserver(measure);
  size.observe(element);
  const overlays = new MutationObserver(schedule);
  overlays.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      'open',
      'hidden',
      'aria-hidden',
      'aria-modal',
      'data-state',
      ...(themed ? ['class'] : []),
    ],
  });
  window.addEventListener('resize', schedule);
  document.addEventListener('visibilitychange', measure);
  measure();
  return () => {
    disposed = true;
    cancelAnimationFrame(frame);
    size.disconnect();
    overlays.disconnect();
    window.removeEventListener('resize', schedule);
    document.removeEventListener('visibilitychange', measure);
    void send({ visible: false, bounds: null }).catch(() => {});
  };
}
