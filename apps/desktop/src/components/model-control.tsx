import { useEffect, useMemo, useId, useRef, useState } from 'react';
import {
  Box,
  Check,
  ChevronRight,
  ChevronDown,
  Cpu,
  LoaderCircle,
  RefreshCw,
  Search,
  Settings2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FloatingPanel } from './floating-panel';
import './model-control.css';
import { ProviderPicker } from './provider-picker';

export interface ModelOption {
  provider: string;
  providerName: string;
  modelId: string;
  name: string;
  vision?: boolean;
}

// Keep only successful route/model pairs. Provider names, endpoints and keys stay out of storage.
const recentStorage = 'dlow-recent-models-v1';
const optionKey = ({ provider, modelId }: Pick<ModelOption, 'provider' | 'modelId'>) =>
  JSON.stringify([provider, modelId]);
function readRecent(): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(recentStorage) ?? '[]');
    if (Array.isArray(data)) return data.filter((key) => typeof key === 'string').slice(0, 3);
  } catch {
    // A broken preference must not prevent selecting a model.
  }
  return [];
}

export function ModelControl({
  options,
  providers,
  value,
  busy,
  loading,
  refreshDisabled,
  onChange,
  onRefresh,
  onSettings,
  selectionPending = false,
}: {
  options: ModelOption[];
  providers: {
    id: string;
    name: string;
    serviceId?: string;
    serviceName?: string;
    groupName?: string;
    universal?: boolean;
  }[];
  value: { provider: string; modelId: string };
  busy: boolean;
  loading: boolean;
  refreshDisabled: boolean;
  onChange: (provider: string, modelId: string) => void | Promise<unknown>;
  onRefresh: () => void;
  onSettings: () => void;
  selectionPending?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const providerAnchor = useRef<HTMLButtonElement>(null);
  const providerContent = useRef<HTMLDivElement>(null);
  const [providerOpen, setProviderOpen] = useState(false);
  const [recent, setRecent] = useState(readRecent);
  const [scopeChoice, setScopeChoice] = useState('*');
  const [groupChoice, setGroupChoice] = useState('*');
  const routes = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);
  const serviceOf = (id: string) => routes.get(id)?.serviceId ?? id;
  const scope = providers.some((p) => serviceOf(p.id) === scopeChoice) ? scopeChoice : '*';
  const setScope = (id: string) => {
    setScopeChoice(id);
    setGroupChoice('*');
  };
  const [compact, setCompact] = useState(window.innerWidth <= 760);
  useEffect(() => {
    const owner = anchor.current?.closest('.page-chat');
    const resize = () =>
      setCompact(window.innerWidth <= 760 || (!!owner?.clientWidth && owner.clientWidth < 720));
    const observer = new ResizeObserver(resize);
    if (owner) observer.observe(owner);
    window.addEventListener('resize', resize);
    resize();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, []);
  const choices = useMemo(() => {
    const services = new Map<string, { name: string; groups: number; models: Set<string> }>();
    for (const provider of providers) {
      const id = provider.serviceId ?? provider.id;
      const group = services.get(id) ?? {
        name: provider.serviceName ?? provider.name,
        groups: 0,
        models: new Set<string>(),
      };
      group.groups++;
      services.set(id, group);
    }
    for (const option of options)
      services
        .get(routes.get(option.provider)?.serviceId ?? option.provider)
        ?.models.add(option.modelId);
    return Array.from(services, ([id, entry]) => ({
      id,
      name: entry.name,
      groups: entry.groups,
      count: entry.models.size,
    }));
  }, [providers, routes, options]);
  const groupService = choices.length === 1 ? choices[0].id : scope;
  const groupChoices = providers.filter((p) => serviceOf(p.id) === groupService);
  const allowGroups = groupChoices.length > 1 && !groupChoices.some((p) => p.universal);
  const groupScope =
    allowGroups && groupChoices.some((p) => p.id === groupChoice) ? groupChoice : '*';
  const scoped = useMemo(
    () =>
      scope === '*' && groupScope === '*'
        ? options
        : options.filter(
            (option) =>
              (scope === '*' ||
                (routes.get(option.provider)?.serviceId ?? option.provider) === scope) &&
              (groupScope === '*' || option.provider === groupScope),
          ),
    [options, scope, groupScope, routes],
  );
  const differentRoute =
    (scope !== '*' && scope !== serviceOf(value.provider)) ||
    (groupScope !== '*' && groupScope !== value.provider);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const current = options.find(
    (option) => option.provider === value.provider && option.modelId === value.modelId,
  );
  const term = query.trim().toLocaleLowerCase();
  // Render one flat list in keyboard order. Promoting a recent model never duplicates it.
  const { filtered, recentCount } = useMemo(() => {
    if (term)
      return {
        filtered: scoped.filter((option) =>
          `${option.name} ${option.modelId} ${option.providerName}`
            .toLocaleLowerCase()
            .includes(term),
        ),
        recentCount: 0,
      };
    if (!recent.length || scope !== '*' || groupScope !== '*')
      return { filtered: scoped, recentCount: 0 };
    const byKey = new Map(scoped.map((option) => [optionKey(option), option]));
    const first: ModelOption[] = [];
    for (const key of recent) {
      const option = byKey.get(key);
      if (option && byKey.delete(key)) first.push(option);
    }
    return { filtered: [...first, ...byKey.values()], recentCount: first.length };
  }, [term, scoped, recent, scope, groupScope]);
  const index = Math.min(highlight, filtered.length - 1);
  const optionId = (n: number) => `${id}-model-${n}`;
  const close = () => {
    setOpen(false);
    setProviderOpen(false);
    setScope('*');
    setQuery('');
  };
  const choose = async (option: ModelOption) => {
    if (busy || selectionPending) return;
    close();
    anchor.current?.focus();
    try {
      if ((await onChange(option.provider, option.modelId)) === false) return;
      const key = optionKey(option);
      const next = [key, ...recent.filter((id) => id !== key)].slice(0, 3);
      setRecent(next);
      try {
        localStorage.setItem(recentStorage, JSON.stringify(next));
      } catch {
        /* Session only. */
      }
    } catch {
      // The host reports errors; selection continues to reflect its actual value.
    } finally {
      requestAnimationFrame(() => {
        const button = anchor.current;
        if (
          button?.getClientRects().length &&
          (document.activeElement === document.body || document.activeElement === button)
        )
          button.focus();
      });
    }
  };
  const show = () => {
    setQuery('');
    setHighlight(Math.max(0, current ? filtered.indexOf(current) : 0));
    setOpen(true);
  };
  useEffect(() => {
    if (busy) close();
  }, [busy]);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      if (window.innerWidth > 760) search.current?.focus();
      else panel.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  useEffect(() => {
    if (open && index >= 0)
      document.getElementById(optionId(index))?.scrollIntoView({ block: 'nearest' });
  }, [open, index, query, scope, groupScope, providerOpen]);
  return (
    <div className="model-selector is-toolbar desktop-model-control">
      <button
        ref={anchor}
        type="button"
        aria-label={t('Change model')}
        title={
          current
            ? `${routes.get(current.provider)?.name ?? current.providerName} · ${current.name}`
            : value.modelId
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={() => (open ? close() : show())}
        onKeyDown={(event) => {
          if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
            event.preventDefault();
            show();
          }
        }}
      >
        {busy ? <LoaderCircle size={14} className="spin" /> : <Cpu size={14} />}
        <span>{current?.name ?? value.modelId}</span>
        <ChevronDown size={12} />
      </button>
      <FloatingPanel
        open={open}
        anchor={anchor}
        onClose={close}
        label={t('Select model')}
        width={432}
        above
        align="start"
        className="model-picker-floating"
        additionalInsideRef={providerContent}
        boundary={anchor.current?.closest('.page-chat')}
      >
        <div
          ref={panel}
          className="model-picker"
          role="dialog"
          aria-label={t('Select model')}
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            const target = event.target as HTMLElement;
            if (
              target !== search.current &&
              target !== panel.current &&
              !target.closest('[role="option"]')
            )
              return;
            let next: number | undefined;
            if (event.key === 'ArrowDown')
              next = filtered.length ? (index + 1) % filtered.length : 0;
            if (event.key === 'ArrowUp')
              next = filtered.length ? (index - 1 + filtered.length) % filtered.length : 0;
            if (event.key === 'Home' && !query) next = 0;
            if (event.key === 'End' && !query) next = filtered.length - 1;
            if (next != null) {
              event.preventDefault();
              setHighlight(Math.max(0, next));
            }
            if (event.key === 'Enter') {
              event.preventDefault();
              if (filtered[index]) choose(filtered[index]);
            }
          }}
        >
          <div className="model-picker-toolbar">
            {!(providerOpen && compact) && (
              <div className="model-picker-search">
                <Search size={15} />
                <input
                  ref={search}
                  role="combobox"
                  aria-label={t('Search models')}
                  aria-autocomplete="list"
                  aria-controls={`${id}-list`}
                  aria-expanded={open}
                  aria-activedescendant={index >= 0 ? optionId(index) : undefined}
                  value={query}
                  placeholder={t(
                    choices.length > 1 || allowGroups
                      ? 'Search models'
                      : 'Search by model or provider…',
                  )}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setHighlight(0);
                  }}
                />
                {!query && choices.length <= 1 && !allowGroups && (
                  <small>
                    {t(filtered.length === 1 ? '1 model' : '{{count}} models', {
                      count: filtered.length,
                    })}
                  </small>
                )}
                {query && (
                  <button
                    type="button"
                    aria-label={t('Clear search')}
                    onClick={() => {
                      setQuery('');
                      setHighlight(0);
                      search.current?.focus();
                    }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            )}
            {(choices.length > 1 || allowGroups) && (
              <div className="model-filters" data-split={choices.length > 1 && allowGroups}>
                {choices.length > 1 && (
                  <button
                    ref={providerAnchor}
                    type="button"
                    className="model-provider-trigger"
                    title={choices.find((p) => p.id === scope)?.name ?? t('All providers')}
                    aria-label={t('Filter providers')}
                    aria-haspopup="dialog"
                    aria-expanded={providerOpen}
                    onClick={() => setProviderOpen((open) => !open)}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowRight') {
                        event.preventDefault();
                        setProviderOpen(true);
                      }
                    }}
                  >
                    <Box size={16} />
                    <span>{choices.find((p) => p.id === scope)?.name ?? t('All providers')}</span>
                    <ChevronRight size={14} />
                  </button>
                )}
                {allowGroups && !(providerOpen && compact) && (
                  <select
                    className="model-group-filter"
                    aria-label={t('Filter groups')}
                    value={groupScope}
                    onChange={(event) => {
                      setGroupChoice(event.target.value);
                      setHighlight(0);
                    }}
                  >
                    <option value="*">{t('All groups')}</option>
                    {groupChoices.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.groupName ?? group.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </div>
          {providerOpen && compact ? (
            <ProviderPicker
              providers={choices}
              selected={scope}
              contentRef={providerContent}
              onSelect={(id) => {
                setScope(id);
                setQuery('');
                setHighlight(0);
                setProviderOpen(false);
                requestAnimationFrame(() => panel.current?.focus());
              }}
              onBack={() => {
                setProviderOpen(false);
                providerAnchor.current?.focus();
              }}
              onManage={() => {
                close();
                onSettings();
              }}
            />
          ) : (
            <div
              className="model-picker-list"
              id={`${id}-list`}
              role="listbox"
              aria-label={t('Models')}
            >
              {!filtered.length && (
                <div className="model-picker-empty">
                  <Search size={21} />
                  <strong>
                    {t(!scoped.length && !term ? 'No models configured' : 'No matching models')}
                  </strong>
                  <span>
                    {t(
                      !scoped.length && !term
                        ? 'Add models in model settings.'
                        : 'Try a model name or provider.',
                    )}
                  </span>
                </div>
              )}
              {open &&
                filtered.map((option, n) => {
                  const selected =
                    option.provider === value.provider && option.modelId === value.modelId;
                  const service = routes.get(option.provider);
                  const detail = [
                    option.name !== option.modelId && option.modelId,
                    providers.length > 1 && option.providerName,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <button
                      type="button"
                      role="option"
                      disabled={selectionPending}
                      id={optionId(n)}
                      key={optionKey(option)}
                      aria-selected={selected}
                      data-highlighted={n === index}
                      tabIndex={-1}
                      title={`${option.name} · ${option.providerName} / ${option.modelId}`}
                      onPointerMove={() => {
                        if (n !== index) setHighlight(n);
                      }}
                      onClick={() => choose(option)}
                    >
                      <span className="model-option-symbol" aria-hidden="true">
                        {service?.universal ? (
                          <img src="/brand.png" alt="" width="17" height="17" />
                        ) : (
                          <Cpu size={16} />
                        )}
                      </span>
                      <span className="model-option-copy">
                        <strong>{option.name}</strong>
                        {detail && <small>{detail}</small>}
                      </span>
                      {n < recentCount && <span className="model-recent">{t('Recent')}</span>}
                      {option.vision && <span className="model-vision">{t('Vision')}</span>}
                      {selected && (
                        <Check className="model-option-check" size={16} aria-label={t('Current')} />
                      )}
                    </button>
                  );
                })}
            </div>
          )}
          <footer>
            <button
              type="button"
              disabled={loading || refreshDisabled || differentRoute}
              onClick={onRefresh}
              title={t(
                differentRoute
                  ? 'Choose a model from this provider before refreshing.'
                  : 'Refresh models',
              )}
            >
              <RefreshCw size={14} className={loading ? 'spin' : ''} />
              {t('Refresh models')}
            </button>
            <button
              type="button"
              onClick={() => {
                close();
                onSettings();
              }}
            >
              <Settings2 size={14} />
              {t('Model settings')}
            </button>
          </footer>
        </div>
      </FloatingPanel>
      {providerOpen && !compact && (
        <FloatingPanel
          open
          anchor={providerAnchor}
          onClose={() => setProviderOpen(false)}
          label={t('Choose provider')}
          side="right"
          closeOnEscape={false}
          boundary={anchor.current?.closest('.page-chat')}
          gap={20}
          align="start"
          width={270}
          className="provider-picker-floating"
        >
          <ProviderPicker
            providers={choices}
            selected={scope}
            contentRef={providerContent}
            onSelect={(id) => {
              setScope(id);
              setQuery('');
              setHighlight(0);
              setProviderOpen(false);
              requestAnimationFrame(() => search.current?.focus());
            }}
            onBack={() => {
              setProviderOpen(false);
              providerAnchor.current?.focus();
            }}
            onManage={() => {
              close();
              onSettings();
            }}
          />
        </FloatingPanel>
      )}
    </div>
  );
}
