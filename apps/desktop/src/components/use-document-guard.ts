import { useLayoutEffect } from 'react';

// The OS can ask to quit while an editor window is hidden in the tray.
// Report just the dirty flag. Keep the document and draft in the renderer.
export function useDocumentGuard(kind: 'office' | 'workspace', unsaved: boolean) {
  useLayoutEffect(() => {
    if (!unsaved) return;
    const notify = (dirty: boolean) => {
      void window.dlowDesktop?.invoke('document_guard', { kind, dirty }).catch(() => {});
    };
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    notify(true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      notify(false);
    };
  }, [kind, unsaved]);
}
