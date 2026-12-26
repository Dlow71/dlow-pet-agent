import type { Indexed, Task } from './document';

// One disposable worker per file. Never transfer the live editor's buffer.
export function processFile(task: Task, signal?: AbortSignal, onWordLayout?: () => void) {
  return new Promise<Indexed>((resolve, reject) => {
    const worker = new Worker(new URL('./office.worker.ts', import.meta.url), { type: 'module' });
    const cancel = () => finish('Cancelled');
    const timeout = setTimeout(() => finish('File processing timed out'), 45000);
    function finish(error?: string, result?: Indexed) {
      signal?.removeEventListener('abort', cancel);
      clearTimeout(timeout);
      worker.terminate();
      if (result) resolve(result);
      else reject(new Error(error || 'File verification failed'));
    }
    // PDF.js also sends worker lifecycle notifications to its parent.
    worker.onmessage = ({ data }) => {
      if (data?.kind === 'word-layout' && !signal?.aborted) onWordLayout?.();
      if (data?.kind === 'office-result') finish(data.error, data.result);
    };
    worker.onerror = () => finish('Cannot load Office engine');
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort', cancel);
    worker.postMessage(task);
  });
}
