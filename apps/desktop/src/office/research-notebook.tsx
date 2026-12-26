import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, LibraryBig } from 'lucide-react';
import type { Workspace } from '@dlow-pet/contracts';
import { command } from '../host';
import type { Slice } from './document';
import { mergeNotes } from './note-merge';

type Note = { revision: string; note: string };
type Props = {
  sessionId: string;
  workspace?: Workspace | null;
  draft?: string;
  update: (text: string) => void;
  selection?: { start: number; length: number };
  add: (s: Slice[], focus?: boolean) => void;
  report: (error: unknown) => void;
  onDirty: (v: boolean) => void;
};

export function ResearchNotebook({
  sessionId,
  workspace,
  draft = '',
  update,
  selection,
  add,
  report,
  onDirty,
}: Props) {
  const { t } = useTranslation();
  const area = useRef<HTMLTextAreaElement>(null);
  const [saved, setSaved] = useState<Note>();
  const [conflict, setConflict] = useState<Note>();
  const [busy, setBusy] = useState(false);
  const [excerpt, setExcerpt] = useState('');
  const [review, setReview] = useState(false);
  const workspaceId = workspace?.id;
  const changed = !!saved && (saved.note !== draft || !!conflict);
  const noteText = excerpt.trim() ? excerpt : draft;
  const combined = conflict && saved ? mergeNotes(saved.note, draft, conflict.note) : undefined;
  useEffect(() => {
    let live = true;
    void command<Note>('office_action', { sessionId, workspaceId, action: 'note' })
      .then((data) => {
        if (live) {
          setSaved(data);
          update(data.note);
        }
      })
      .catch((error) => {
        if (live) report(error);
      });
    return () => {
      live = false;
    };
  }, [sessionId, workspaceId]);
  useEffect(() => {
    onDirty(changed);
  }, [changed, onDirty]);
  useEffect(() => {
    setExcerpt('');
  }, [draft]);
  useEffect(() => {
    const target = area.current;
    if (!selection || !target) return;
    target.focus();
    target.setSelectionRange(selection.start, selection.start + selection.length);
    setExcerpt(target.value.slice(selection.start, selection.start + selection.length));
    target.scrollIntoView({ block: 'center' });
  }, [selection]);

  async function save() {
    if (!saved || !changed || busy || conflict) return;
    setBusy(true);
    try {
      const result = await command<Note & { conflict?: boolean }>('office_action', {
        action: 'save_note',
        sessionId,
        workspaceId,
        note: draft,
        revision: saved.revision,
        returnNoteOnConflict: true,
      });
      if (result.conflict && result.note !== draft) setConflict(result);
      else {
        setSaved(result);
        setReview(false);
      }
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }
  function prepare(value: string) {
    if (!conflict) return;
    // Explicitly accepting a merge changes the draft only. A subsequent save
    // still has to match the exact revision that the user just compared.
    setSaved(conflict);
    update(value);
    setConflict(undefined);
    setReview(value !== conflict.note);
    area.current?.focus();
  }
  return (
    <>
      <div className="os-heading">
        <LibraryBig size={17} />
        {workspace?.name || t('This conversation')} · {t('Research notebook')}
      </div>
      <textarea
        ref={area}
        rows={5}
        aria-label={t('Research notebook')}
        disabled={!saved}
        maxLength={24000}
        value={draft}
        onChange={(e) => update(e.target.value)}
        onSelect={(e) => {
          const el = e.currentTarget;
          setExcerpt(el.value.slice(el.selectionStart, el.selectionEnd));
        }}
        onKeyDown={(e) => {
          if (
            (e.metaKey || e.ctrlKey) &&
            e.key.toLowerCase() === 's' &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault();
            e.stopPropagation();
            void save();
          }
        }}
        placeholder={t('Research question, terminology, supervisor feedback and source excerpts…')}
      />
      {conflict && (
        <section className="os-note-conflict os-block" aria-label={t('Compare notebook edits')}>
          <strong role="status">
            {t('Another window saved this notebook. Your draft is still above.')}
          </strong>
          <small>{t('Latest saved text')}</small>
          <p>{conflict.note || t('Empty notebook')}</p>
          {combined !== undefined && combined !== draft ? (
            <button type="button" onClick={() => prepare(combined)}>
              {t('Combine in draft')}
            </button>
          ) : (
            <small>{t('Check both texts. Edit your draft above to keep what you need.')}</small>
          )}
          <button type="button" onClick={() => prepare(draft)}>
            {t('Continue with my draft')}
          </button>
        </section>
      )}
      {review && changed && !conflict && (
        <small role="status">
          {t('Check the draft and save to confirm. Nothing was overwritten.')}
        </small>
      )}
      <div className="os-line">
        <button disabled={!changed || busy || !!conflict} onClick={() => void save()}>
          {t(
            !saved
              ? 'Loading…'
              : busy
                ? 'Saving notebook…'
                : changed
                  ? 'Save notebook'
                  : 'Saved locally',
          )}
        </button>
        <button
          disabled={!noteText.trim() || noteText.length > 12000}
          onClick={() =>
            add(
              [
                {
                  external: 'note',
                  label: t('Research notebook'),
                  key: 'note',
                  text: noteText,
                  editable: false,
                  offset: 0,
                },
              ],
              true,
            )
          }
        >
          <BookOpen size={13} />
          {t(excerpt.trim() ? 'Use selected text' : 'Use as reference')}
        </button>
      </div>
      {noteText.length > 12000 && (
        <small>{t('Select up to 12,000 characters in the notebook to use as a reference.')}</small>
      )}
      <small>
        {t('Notes stay local. Only added excerpts are sent when you request a review.')}
      </small>
    </>
  );
}
