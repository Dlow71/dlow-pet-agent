import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  Box,
  Layers,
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
  effort,
  selectionPending = false,
}: {
  options: ModelOption[];
  providers: {
    id: string;
    name: string;
    serviceId?: string;
    serviceName?: string;
    groupName?: string;
  }[];
  value: { provider: string; modelId: string };
  busy: boolean;
  loading: boolean;
  refreshDisabled: boolean;
  onChange: (provider: string, modelId: string) => void | Promise<unknown>;
  onRefresh: () => void;
  onSettings: () => void;
  effort?: ReactNode;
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
  const [scopeChoice, setScopeChoice] = useState<string | null>(null);
  const [groupChoice, setGroupChoice] = useState<string | null>(null);
  const currentRoute = providers.find((provider) => provider.id === value.provider);
  const serviceOf = (id: string) => {
    const provider = providers.find((item) => item.id === id);
    return provider?.serviceId ?? id;
  };
  const currentService = serviceOf(value.provider);
  const defaultScope =
    providers.filter((provider) => serviceOf(provider.id) === currentService).length > 1
      ? currentService
      : '*';
  const scope =
    scopeChoice !== null &&
    (scopeChoice === '*' || providers.some((provider) => serviceOf(provider.id) === scopeChoice))
      ? scopeChoice
      : defaultScope;
  const groupScope =
    groupChoice !== null &&
    (groupChoice === '*' ||
      providers.some((provider) => provider.id === groupChoice && serviceOf(provider.id) === scope))
      ? groupChoice
      : scope !== '*' && scope === currentService
        ? value.provider
        : '*';
  const setScope = (id: string) => {
    setScopeChoice(id);
    setGroupChoice(
      id === '*'
        ? '*'
        : (providers.find(
            (provider) => serviceOf(provider.id) === id && provider.id === value.provider,
          )?.id ??
            providers.find((provider) => serviceOf(provider.id) === id)?.id ??
            '*'),
    );
  };
  const groupChoices = providers.filter((provider) => serviceOf(provider.id) === scope);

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
  useEffect(() => {
    setScopeChoice((previous) =>
      previous === null || previous === '*' ? previous : serviceOf(value.provider),
    );
    setGroupChoice((previous) =>
      previous === null || previous === '*' ? previous : value.provider,
    );
  }, [value.provider]);
  const choices = [...new Set(providers.map((provider) => serviceOf(provider.id)))].map((id) => {
    const members = providers.filter((provider) => serviceOf(provider.id) === id);
    return {
      id,
      name: members[0].serviceName ?? members[0].name,
      groups: members.length,
      count: new Set(
        options
          .filter((option) => members.some((member) => member.id === option.provider))
          .map((option) => option.modelId),
      ).size,
    };
  });
  const scoped = options.filter(
    (option) =>
      (scope === '*' || serviceOf(option.provider) === scope) &&
      (scope === '*' || groupScope === '*' || option.provider === groupScope),
  );
  const differentRoute =
    scope !== '*' &&
    (scope !== serviceOf(value.provider) || (groupScope !== '*' && groupScope !== value.provider));
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const current = options.find(
    (option) => option.provider === value.provider && option.modelId === value.modelId,
  );
  const term = query.trim().toLocaleLowerCase();
  const filtered = scoped.filter((option) =>
    `${option.name} ${option.modelId} ${option.providerName} ${option.provider}`
      .toLocaleLowerCase()
      .includes(term),
  );
  const groups = [...new Set(filtered.map((option) => option.provider))];
  const index = Math.min(highlight, filtered.length - 1);
  const optionId = (n: number) => `${id}-model-${n}`;
  const close = () => {
    setOpen(false);
    setProviderOpen(false);
    setQuery('');
  };
  const choose = async (option: ModelOption) => {
    if (busy || selectionPending) return;
    close();
    anchor.current?.focus();
    try {
      await onChange(option.provider, option.modelId);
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
    setHighlight(
      Math.max(
        0,
        scoped.findIndex((option) => option === current),
      ),
    );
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
        title={current ? `${current.providerName} · ${current.name}` : value.modelId}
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
        {currentRoute?.groupName &&
          providers.filter((provider) => serviceOf(provider.id) === serviceOf(value.provider))
            .length > 1 && <small className="current-model-group">{t(currentRoute.groupName)}</small>}
        <ChevronDown size={12} />
      </button>
      <FloatingPanel
        open={open}
        anchor={anchor}
        onClose={close}
        label={t('Select model')}
        width={352}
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
          <header>
            <strong>{t('Select model')}</strong>
            <span>
              {t(filtered.length === 1 ? '1 model' : '{{count}} models', {
                count: filtered.length,
              })}
            </span>
          </header>
          <button
            ref={providerAnchor}
            type="button"
            className="model-provider-trigger"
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
            <small>
              {scope === '*'
                ? choices.length
                : groupChoices.length > 1
                  ? t('{{count}} groups', { count: groupChoices.length })
                  : 'API'}
            </small>
            <ChevronRight size={14} />
          </button>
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
            <>
              {scope !== '*' && groupChoices.length > 1 && (
                <div className="model-group-filter" role="group" aria-label={t('Filter groups')}>
                  <button
                    type="button"
                    aria-pressed={groupScope === '*'}
                    onClick={() => {
                      setGroupChoice('*');
                      setQuery('');
                      setHighlight(0);
                    }}
                  >
                    {t('All groups')}
                  </button>
                  {groupChoices.map((group) => (
                    <button
                      type="button"
                      key={group.id}
                      aria-pressed={groupScope === group.id}
                      onClick={() => {
                        setGroupChoice(group.id);
                        setQuery('');
                        setHighlight(0);
                      }}
                    >
                      <Layers size={12} />
                      <span>{t(group.groupName ?? 'Default group')}</span>
                    </button>
                  ))}
                </div>
              )}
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
                  placeholder={t('Search by model or provider…')}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setHighlight(0);
                  }}
                />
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
                {groups.map((provider) => (
                  <div
                    className="model-picker-group"
                    role="group"
                    aria-label={
                      filtered.find((option) => option.provider === provider)!.providerName
                    }
                    key={provider}
                  >
                    <div className="model-picker-provider" aria-hidden="true">
                      <span>
                        {filtered.find((option) => option.provider === provider)!.providerName}
                      </span>
                    </div>
                    {filtered.map((option, n) => {
                      if (option.provider !== provider) return null;
                      const selected =
                        option.provider === value.provider && option.modelId === value.modelId;
                      return (
                        <button
                          type="button"
                          role="option"
                          disabled={selectionPending}
                          id={optionId(n)}
                          key={option.modelId}
                          aria-selected={selected}
                          data-highlighted={n === index}
                          tabIndex={-1}
                          title={`${option.name} · ${option.providerName} / ${option.modelId}`}
                          onPointerMove={() => setHighlight(n)}
                          onClick={() => choose(option)}
                        >
                          <span className="model-option-check">
                            {selected && <Check size={15} />}
                          </span>
                          <span className="model-option-copy">
                            <strong>{option.name}</strong>
                            {option.name !== option.modelId && <small>{option.modelId}</small>}
                          </span>
                          {option.vision && <span className="model-vision">{t('Vision')}</span>}
                          {selected && <span className="model-option-current">{t('Current')}</span>}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </>
          )}
          {effort && <div className="model-picker-effort">{effort}</div>}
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
