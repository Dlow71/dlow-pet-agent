import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  writingHints,
  writingTips,
  type WritingHint,
} from '../../../../packages/contracts/src/writing';
import type { Piece, Slice } from './document';
import { sampleCandidate } from './review-scope';

export const voicePrompt =
  'Edit lightly in my voice. Keep characteristic wording, technical terms, concrete details, quotations, figures, units, limitations and citations. Cut generic openings, inflated claims and repeated conclusions only where needed. Change no facts. Explain each edit and leave good sentences alone.';
const note = 'Local reading prompts only. They do not determine authorship or change your text.';
function short(s: string, n = 32) {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length <= n ? line : line.slice(0, n).replace(/[\uD800-\uDBFF]$/, '') + '…';
}
export function VoicePanel({ scope, sample }: { scope: Slice[]; sample: (n: number) => void }) {
  const { t } = useTranslation();
  const { candidates, selected, items, targets } = useMemo(() => {
    const targets = scope.filter((s) => s.editable && !s.styleOnly);
    const selected = scope.findIndex((s) => s.styleOnly) + 1;
    const candidates = scope.flatMap((p, i) =>
      sampleCandidate(p) && (p.styleOnly || scope.some((s) => s !== p && s.editable))
        ? [i + 1]
        : [],
    );
    const items = targets.flatMap((s) => writingHints(s.text).map((hint) => ({ s, hint })));
    return { candidates, selected, items, targets };
  }, [scope]);
  if (!targets.length && !selected) return null;
  return (
    <details className="os-voice">
      <summary>
        {t('Voice and wording')}
        {selected > 0 && ' · ' + t('Sample {{id}}', { id: selected })}
        {items.length > 0 && ' · ' + t('{{count}} prompts', { count: items.length })}
      </summary>
      <div className="os-voice-body">
        <label>
          {t('Voice sample')}
          <select
            className="os-select"
            value={selected}
            disabled={!candidates.length}
            onChange={(e) => sample(Number(e.target.value))}
          >
            <option value={0}>{t('Keep the voice of each excerpt')}</option>
            {candidates.map((id) => {
              const s = scope[id - 1];
              return (
                <option key={id} value={id}>
                  {id} · {short(s.label, 22)} · {short(s.text, 22)}
                </option>
              );
            })}
          </select>
        </label>
        {!selected && (
          <small>
            {t('Add a paragraph you wrote as a reference to guide tone and sentence rhythm.')}
          </small>
        )}
        {items.length > 0 && (
          <>
            <small>{t(note)}</small>
            <ol>
              {items.map(({ s, hint }) => (
                <li key={s.key + ':' + hint.kind}>
                  <small>{s.label}</small>
                  <div>
                    <mark>{short(s.text.slice(hint.start, hint.end), 54)}</mark> ·{' '}
                    {t(writingTips[hint.kind])}
                  </div>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </details>
  );
}
type Match = { piece: Piece; message: string; detail: string; highlight: WritingHint };
type Results = { pieces: Piece[]; matches: Match[]; skipped: number };
const empty: Match[] = [];
export function useWording(pieces: Piece[], active: boolean) {
  const [results, setResults] = useState<Results>();
  // Large manuscripts are checked only on demand, in small slices. Search
  // and navigation use the same result without rescanning on every key.
  useEffect(() => {
    if (!active || results?.pieces === pieces) return;
    const matches: Match[] = [];
    let i = 0,
      skipped = 0;
    function scan() {
      const end = performance.now() + 6;
      do {
        const piece = pieces[i++];
        if (!piece?.text || piece.contents) continue;
        if (piece.text.length > 12000) {
          skipped++;
          continue;
        }
        const first = writingHints(piece.text)[0];
        if (first)
          matches.push({ piece, message: writingTips[first.kind], detail: '', highlight: first });
      } while (i < pieces.length && performance.now() < end);
      if (i < pieces.length) timer = window.setTimeout(scan, 0);
      else setResults({ pieces, matches, skipped });
    }
    let timer = window.setTimeout(scan, 0);
    return () => window.clearTimeout(timer);
  }, [pieces, active, results]);
  const current = results?.pieces === pieces ? results : undefined;
  return {
    pending: active && !current,
    items: current?.matches ?? empty,
    skipped: current?.skipped ?? 0,
  };
}

export function WordingNote({ pending, skipped }: { pending: boolean; skipped: number }) {
  const { t } = useTranslation();
  return (
    <div className="os-info">
      {t(pending ? 'Reading the wording locally…' : note)}
      {!!skipped && (
        <p>{t('Skipped {{count}} passages longer than 12,000 characters.', { count: skipped })}</p>
      )}
    </div>
  );
}

export function WordingText({ text, hint }: { text: string; hint?: WritingHint }) {
  if (!hint) return <>{text}</>;
  return (
    <>
      {text.slice(0, hint.start)}
      <mark>{text.slice(hint.start, hint.end)}</mark>
      {text.slice(hint.end)}
    </>
  );
}
