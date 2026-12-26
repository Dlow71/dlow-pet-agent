import { unzipSync } from 'fflate';
import { createFontProvider } from '@betteroffice/fonts';
import { inspectSubmission } from '../../../../packages/capabilities/src/word-checks';

// Runs only on request in the disposable Office worker. Do not install any
// fonts, fetch font data or send the document to a model to inspect its layout.
export function checkSubmission(bytes: Uint8Array) {
  let total = 0;
  const xml = unzipSync(bytes, {
    filter(entry) {
      total += entry.originalSize;
      if (total > 96 * 1024 * 1024) throw new Error('File verification failed');
      return (
        /^(?:word\/_rels\/document\.xml\.rels|(?:.*\/)?[^/]+\.xml)$/i.test(entry.name) &&
        !/^word\/(?:media|embeddings|charts|diagrams|theme)\//i.test(entry.name)
      );
    },
  });
  const { summary, fonts } = inspectSubmission(new Map(Object.entries(xml)));
  // A named substitute (e.g. 宋体) is still not an exact rendering guarantee.
  // The resolver returns a lazy loader. Never invoke it during an inventory.
  const bundled = createFontProvider({ fontSource: 'bundled' });
  const unmatched = fonts.filter((name) => !bundled.resolveFamily(name, false, false));
  return {
    summary,
    unmatched,
  };
}
export type Submission = ReturnType<typeof checkSubmission>;
