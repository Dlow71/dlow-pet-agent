import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { Box, Check, Layers, Search, Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export interface ProviderChoice {
  id: string;
  name: string;
  count: number;
  groups?: number;
}

export function ProviderPicker({
  providers,
  selected,
  contentRef,
  onSelect,
  onBack,
  onManage,
}: {
  providers: ProviderChoice[];
  selected: string;
  contentRef: RefObject<HTMLDivElement | null>;
  onSelect: (id: string) => void;
  onBack: () => void;
  onManage: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(() =>
    selected === '*' ? 0 : Math.max(0, providers.findIndex((p) => p.id === selected) + 1),
  );
  const all: ProviderChoice = {
    id: '*',
    name: t('All providers'),
    count: providers.reduce((n, p) => n + p.count, 0),
  };
  const choices = [all, ...providers].filter((p) =>
    `${p.name} ${p.id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const index = Math.min(highlight, choices.length - 1);
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      window.innerWidth > 760 ? search.current?.focus() : contentRef.current?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    if (index >= 0) document.getElementById(`${id}-${index}`)?.scrollIntoView({ block: 'nearest' });
  }, [index, query]);
  return (
    <div
      ref={contentRef}
      className="provider-picker"
      role="dialog"
      aria-label={t('Choose provider')}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'ArrowLeft' && !query) {
          event.preventDefault();
          event.stopPropagation();
          onBack();
          return;
        }
        if ((event.target as HTMLElement).closest('.provider-manage')) return;
        if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          setHighlight(
            choices.length
              ? (index + (event.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length
              : 0,
          );
        }
        if (event.key === 'Enter' && !(event.target as HTMLElement).closest('.provider-manage')) {
          event.preventDefault();
          event.stopPropagation();
          if (choices[index]) onSelect(choices[index].id);
        }
      }}
    >
      <header>
        <strong>{t('Choose provider')}</strong>
        <span>{providers.length}</span>
      </header>
      <label className="model-picker-search">
        <Search size={14} />
        <input
          ref={search}
          type="search"
          role="combobox"
          aria-label={t('Search providers')}
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={index >= 0 ? `${id}-${index}` : undefined}
          value={query}
          placeholder={t('Search providers…')}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight(0);
          }}
        />
      </label>
      <div
        id={`${id}-list`}
        role="listbox"
        aria-label={t('Providers')}
        className="provider-picker-list"
      >
        {!choices.length && <p className="provider-empty">{t('No matching providers')}</p>}
        {choices.map((p, n) => (
          <button
            type="button"
            role="option"
            key={p.id}
            id={`${id}-${n}`}
            tabIndex={-1}
            aria-selected={p.id === selected}
            data-highlighted={n === index}
            onPointerMove={() => setHighlight(n)}
            onClick={() => onSelect(p.id)}
            title={p.name}
          >
            {p.id === '*' ? <Layers size={16} /> : <Box size={16} />}
            <span>
              {p.name}
              {p.groups != null && p.groups > 1 && (
                <em>{t('{{count}} groups', { count: p.groups })}</em>
              )}
            </span>
            <small>{p.count}</small>
            <span className="provider-choice-check">
              {p.id === selected && <Check size={14} />}
            </span>
          </button>
        ))}
      </div>
      <button type="button" className="provider-manage" onClick={onManage}>
        <Settings2 size={14} />
        {t('Manage models')}
      </button>
    </div>
  );
}
