import { feedbackLocation, feedbackThreads } from '../../../../packages/contracts/src/feedback';
import {
  officeFormat,
  type OfficeFile,
  type OfficeSource,
} from '../../../../packages/contracts/src/office';
import type { Indexed, Piece, Slice } from './document';
import { feedbackText } from './feedback';
import { matchQuery } from './research';
import type { SourceCache } from './source-cache';
import { sourceInfo, type SourceItem } from './source-list';

export type ReferenceFile =
  (OfficeFile & { expanded?: number }) | { base: string; unchanged: true };
type Options = {
  files: SourceItem[];
  cache: SourceCache;
  term: string;
  linkFeedback: boolean;
  signal: AbortSignal;
  parallel: boolean;
  read: (source: OfficeSource, base?: string) => Promise<ReferenceFile>;
  index: (file: OfficeFile, signal: AbortSignal) => Promise<Indexed>;
  progress: (message: string) => void;
  t: (key: string) => string;
};
type Batch = { found: Slice[]; warning?: string; updated?: string };

// Host reads and validation stay sequential. Only overlap parsing for two
// small sources, using the checked expanded size for compressed packages.
function lightweight(file: ReferenceFile) {
  if ('unchanged' in file) return true;
  return (
    file.bytes.byteLength <= 512 * 1024 &&
    (!officeFormat(file.name) || (file.expanded !== undefined && file.expanded <= 6 * 1024 * 1024))
  );
}

export async function searchSources({
  files,
  cache,
  term,
  linkFeedback,
  signal,
  parallel,
  read,
  index,
  progress,
  t,
}: Options) {
  const match = matchQuery(term);
  const batches: Batch[] = files.map(() => ({ found: [] }));
  const fail = (i: number, e: unknown) => {
    if (!signal.aborted)
      batches[i].warning =
        files[i].name + ' · ' + t(e instanceof Error ? e.message : 'File unavailable');
  };
  const pending = new Map<number, Promise<void>>();
  let done = 0;
  function report(i: number) {
    if (!signal.aborted) progress(done + ' / ' + files.length + ' · ' + files[i].name);
  }
  for (const [i, source] of files.entries()) {
    if (signal.aborted) break;
    report(i);
    const key = JSON.stringify(source.source);
    const prior = cache.get(key);
    let file: ReferenceFile;
    try {
      file = await read(source.source, prior?.base);
    } catch (error) {
      fail(i, error);
      done++;
      continue;
    }
    const overlap = parallel && lightweight(file);
    if (!overlap) await Promise.all(pending.values());
    if (signal.aborted) break;
    const batch = batches[i];
    async function collect() {
      let pieces: Piece[];
      if ('unchanged' in file) {
        if (!prior || prior.base !== file.base) throw new Error('File changed on disk');
        pieces = prior.pieces;
      } else {
        const indexed = await index(file, signal);
        if (signal.aborted) return;
        pieces = indexed.pieces;
        if (indexed.feedback) {
          const entries = feedbackThreads(indexed.feedback.entries);
          pieces = [
            ...entries.map((thread): Piece => ({
              at: { kind: 'reference' },
              label: t('Feedback') + ' · ' + feedbackLocation(thread.entry),
              text: feedbackText(thread, t).slice(0, 12000),
              readOnly: true,
              key: 'feedback-' + thread.entry.id,
            })),
            ...pieces,
          ];
          if (!pieces.length) throw new Error('No readable text');
        }
        if (prior && prior.base !== file.base) batch.updated = source.name;
        cache.put(key, file.base, pieces);
      }
      const prefix = sourceInfo(source, t).shortName.slice(-210) + ' · ';
      for (const p of pieces) {
        if (p.at.kind === 'speakerNote' || !p.text.trim() || !match(p)) continue;
        if (batch.found.length === 30) {
          batch.warning =
            source.name + ' · ' + t('Showing the first 30 matches. Narrow the search to see more.');
          break;
        }
        batch.found.push({
          key: source.id + '-' + file.base + '-' + p.key,
          offset: 0,
          label: prefix + p.label,
          text: p.text,
          display: p.display,
          editable: false,
          external: file.base,
          ...(linkFeedback && p.key.startsWith('feedback-')
            ? {
                feedback: true,
                feedbackId: p.key.slice('feedback-'.length),
                feedbackOrigin: {
                  name: source.name,
                  source: source.source,
                  imported: source.imported,
                },
              }
            : {}),
        });
      }
    }
    // Each job owns one batch, so a fast second file cannot reorder the
    // first file's hits, warnings, attachment identities or attribution.
    const job = collect()
      .catch((e) => fail(i, e))
      .finally(() => {
        done++;
        pending.delete(i);
        const next = pending.keys().next();
        if (!next.done) report(next.value);
      });
    pending.set(i, job);
    if (!overlap) await job;
    else if (pending.size >= 2) await Promise.race(pending.values());
  }
  await Promise.all(pending.values());
  if (signal.aborted) return;
  return {
    found: batches.flatMap((b) => b.found),
    failed: batches.flatMap((b) => (b.warning ? [b.warning] : [])),
    updated: batches.flatMap((b) => (b.updated ? [b.updated] : [])),
  };
}
