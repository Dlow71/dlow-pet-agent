import { useTranslation } from 'react-i18next';
import type { Piece } from './document';
import { scopeContext, type ScopeChange } from './review-scope';

export function ScopeChoice({
  change,
  pieces,
  decide,
}: {
  change: ScopeChange;
  pieces: Piece[];
  decide: (accept: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="os-scope-choice">
      <strong role="status">{t('Which selection should be used?')}</strong>
      <p className="os-info">{t('One range per passage. Other selections stay in place.')}</p>
      {change.conflicts.map(({ previous, incoming }) => {
        const text = pieces.find((p) => p.key === incoming.key)?.text ?? '';
        return (
          <article key={incoming.key} className="os-block">
            <strong>{incoming.label}</strong>
            {[previous, incoming].map((item, i) => {
              const { before, after } = scopeContext(text, item);
              return (
                <div key={i}>
                  <small>
                    {t(i ? 'New selection' : 'Current selection')} ·{' '}
                    {t(item.styleOnly ? 'Voice sample' : item.editable ? 'Editable' : 'Reference')}
                  </small>
                  <p>
                    {before}
                    <mark>{item.text}</mark>
                    {after}
                  </p>
                </div>
              );
            })}
          </article>
        );
      })}
      <div className="os-line os-bottom">
        <button onClick={() => decide(false)}>{t('Keep current')}</button>
        <button className="os-primary" onClick={() => decide(true)}>
          {t('Use new selection')}
        </button>
      </div>
    </div>
  );
}
