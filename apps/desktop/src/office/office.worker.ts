import { configureFontCdn } from '@betteroffice/fonts';
import { processFile } from './engine';
import type { Task } from './document';

configureFontCdn({ baseUrl: false, remote: 'off' });
self.onmessage = async ({ data }: MessageEvent<Task>) => {
  try {
    self.postMessage({ kind: 'office-result', result: await processFile(data) });
  } catch (error) {
    self.postMessage({
      kind: 'office-result',
      error: error instanceof Error ? error.message : 'File verification failed',
    });
  }
};
