import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileCheck2, LocateFixed, ChevronRight, LoaderCircle } from 'lucide-react';
import { processFile } from './jobs';
import { wordParagraph, type Piece } from './document';
import type { Submission } from './submission';
import './submission.css';

// Reuse only the same local bytes. Save, undo and file switches invalidate
// naturally. Closed files aren't retained by this cache.
const checked = new WeakMap<Uint8Array, Submission>();
type Props = {
  file: { name: string; bytes: Uint8Array };
  pieces: Piece[];
  locate: (piece: Piece) => void;
  feedback: () => void;
};

export function SubmissionCheck({ file: { name, bytes }, pieces, locate, feedback }: Props) {
  const { t } = useTranslation();
  const [last, setLast] = useState<{ bytes: Uint8Array; data?: Submission }>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (checked.has(bytes)) return;
    const control = new AbortController();
    void processFile({ name, bytes, submission: true }, control.signal)
      .then((result) => {
        if (control.signal.aborted) return;
        if (result.submission) checked.set(bytes, result.submission);
        setLast({ bytes, data: result.submission });
      })
      .catch(() => {
        if (!control.signal.aborted) setLast({ bytes });
      });
    return () => control.abort();
  }, [name, bytes, attempt]);
  const data = checked.get(bytes) ?? (last?.bytes === bytes ? last.data : undefined);
  if (!data) {
    return last?.bytes === bytes ? (
      <div className="os-line">
        <small>{t('File checks were incomplete. Review the original in Word or WPS.')}</small>
        <button
          onClick={() => {
            setLast(undefined);
            retry((n) => n + 1);
          }}
        >
          {t('Retry')}
        </button>
      </div>
    ) : (
      <div className="os-line" role="status">
        <LoaderCircle size={14} className="spin" />
        {t('Checking this file locally…')}
      </div>
    );
  }
  const {
    summary: { metadata, review, fields, partial, fieldChecks },
    unmatched,
  } = data;
  const personal = [
    metadata.creator && t('Author'),
    metadata.lastEditor && t('Last editor'),
    metadata.organization && t('Company or manager'),
    (metadata.reviewAuthors || metadata.people) && t('Reviewer information'),
  ]
    .filter(Boolean)
    .join(' · ');
  const targets: Piece[] = [];
  for (const { part, paragraph } of fieldChecks.positions) {
    if (part !== 'word/document.xml') continue;
    const p = wordParagraph(pieces, paragraph);
    if (p && p.sourceParagraph === paragraph && !targets.includes(p)) targets.push(p);
  }
  const risks = [
    fieldChecks.missingBookmarks &&
      t('Missing bookmark targets') + ' ' + fieldChecks.missingBookmarks,
    fieldChecks.errorText && t('Possible field errors') + ' ' + fieldChecks.errorText,
  ]
    .filter(Boolean)
    .join(' · ');
  const fieldInfo = [
    fields.contents && t('Contents fields') + ' ' + fields.contents,
    fields.references && t('Cross-references') + ' ' + fields.references,
    fields.sequences && t('Automatic numbering') + ' ' + fields.sequences,
    fields.pages && t('Page fields') + ' ' + fields.pages,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <section className="os-submission" aria-label={t('Before submission')}>
      <div className="os-heading">
        <FileCheck2 size={16} />
        {t('Before submission')}
        <small>{t('Local check')}</small>
      </div>
      {partial && (
        <p className="os-warning">
          {t('File checks were incomplete. Review the original in Word or WPS.')}
        </p>
      )}
      {risks && (
        <div className="os-submit-risk">
          <strong>{risks}</strong>
          <p>
            {t('Check the links and refresh the fields in Word or WPS. Locations may overlap.')}
          </p>
          {targets.length > 0 && (
            <div className="os-line">
              {targets.map((p) => (
                <button key={p.key} type="button" className="os-link" onClick={() => locate(p)}>
                  <LocateFixed size={12} />
                  {p.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {(review.comments > 0 || review.revisions > 0) && (
        <div>
          <button className="os-link" type="button" onClick={feedback}>
            {t('Comments incl. replies')} {review.comments} · {t('Revisions')} {review.revisions}
            <ChevronRight size={14} />
          </button>
          <p>{t('These records are in the file even if marked done locally.')}</p>
        </div>
      )}
      {review.trackChanges && <p>{t('Track Changes is enabled in the document.')}</p>}
      <details>
        <summary>
          {t('Anonymous review')}
          <span>{t(personal ? 'Check identity details' : 'Check manually')}</span>
        </summary>
        {personal && (
          <p>
            {t('Identity fields detected')} · {personal}
          </p>
        )}
        <p>
          {t(
            'Check a copy for names, acknowledgements, headers, images and the filename. Metadata alone cannot prove anonymity.',
          )}
        </p>
      </details>
      <details>
        <summary>
          {t('Layout and fields')}
          <span>
            {unmatched.length
              ? t('Check font substitutions') + ' ' + unmatched.length
              : t('Verify pagination')}
          </span>
        </summary>
        {unmatched.length > 0 && (
          <p>
            {t('No matching bundled family')} · <bdi>{unmatched.join(' · ')}</bdi>
          </p>
        )}
        {fieldInfo && <p>{fieldInfo}</p>}
        <p>
          {t(
            'Only explicit font names are checked. Theme fonts and substitute metrics can change line breaks. Refresh fields and check the exported PDF.',
          )}
        </p>
      </details>
    </section>
  );
}
