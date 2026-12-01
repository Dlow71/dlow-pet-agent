import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Check, Layers3, Minimize2, Minus } from 'lucide-react';
import type { ContextUsage, ProviderSettings } from '@dlow-pet/contracts';
import './context-indicator.css';

export function ContextIndicator({
  usage,
  provider,
  busy,
  active,
  sessionId,
  onCompact,
}: {
  usage?: ContextUsage | null;
  provider: ProviderSettings;
  busy: boolean;
  active: boolean;
  sessionId: string;
  onCompact: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0, ready: false });
  const trigger = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pinned = useRef(false);
  const ignoreFocus = useRef(false);
  const id = useId();
  const limit = provider.contextWindow ?? 131072;
  const reserve = provider.maxTokens ?? 8192;
  const changed =
    !!usage &&
    (usage.modelId !== provider.model ||
      (!!usage.baseUrl &&
        usage.baseUrl.replace(/\/+$/, '') !== provider.baseUrl.replace(/\/+$/, '')) ||
      usage.api !== (provider.api ?? 'openai-completions'));
  const known =
    !!usage && !changed && Number.isFinite(usage.usedTokens) && usage.usedTokens >= 0 && limit > 0;
  const used = known ? usage.usedTokens : 0;
  const percent = (used / limit) * 100;
  const clamped = Math.min(100, Math.max(0, percent));
  const approximate = known && usage.source === 'estimated';
  const numbers = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  const compact = new Intl.NumberFormat(i18n.language, {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  const full = (value: number) => new Intl.NumberFormat(i18n.language).format(value);
  const percentage = known
    ? `${approximate ? '≈' : ''}${percent > 0 && percent < 0.1 ? '<0.1' : numbers.format(percent)}%`
    : '—';
  const tone = known && percent >= 95 ? 'critical' : known && percent >= 80 ? 'warning' : 'normal';
  const response = known ? usage.lastResponse : undefined;
  const estimate = known ? usage.requestEstimate : undefined;
  const estimateTotal = estimate ? estimate.messages + estimate.tools + estimate.system : 0;
  const close = () => {
    clearTimeout(timer.current);
    pinned.current = false;
    setOpen(false);
  };
  const enter = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(true), 130);
  };
  const leave = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (
        !pinned.current &&
        !card.current?.contains(document.activeElement) &&
        document.activeElement !== trigger.current
      )
        setOpen(false);
    }, 180);
  };
  useEffect(() => {
    close();
    return () => clearTimeout(timer.current);
  }, [sessionId, active]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        !trigger.current?.contains(event.target as Node) &&
        !card.current?.contains(event.target as Node)
      )
        close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
      ignoreFocus.current = document.activeElement !== trigger.current;
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !active) return;
    const measure = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      const panel = card.current?.getBoundingClientRect();
      if (!anchor || !panel) return;
      const above = anchor.top - panel.height - 12;
      const below = anchor.bottom + 12;
      const preferred = above >= 12 || below + panel.height > innerHeight - 12 ? above : below;
      setPosition({
        left: Math.max(12, Math.min(anchor.left - 10, innerWidth - panel.width - 12)),
        top: Math.max(12, Math.min(preferred, innerHeight - panel.height - 12)),
        ready: true,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (card.current) observer.observe(card.current);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, active]);

  return (
    <div
      className="context-indicator"
      data-tone={tone}
      onPointerEnter={enter}
      onPointerLeave={leave}
    >
      <button
        ref={trigger}
        type="button"
        className="context-trigger"
        aria-label={`${t('Context usage')}: ${percentage}`}
        aria-haspopup="dialog"
        aria-expanded={open && active}
        aria-controls={open && active ? id : undefined}
        onFocus={() => {
          if (ignoreFocus.current) ignoreFocus.current = false;
          else {
            clearTimeout(timer.current);
            setOpen(true);
          }
        }}
        onBlur={leave}
        onClick={() => {
          clearTimeout(timer.current);
          if (pinned.current) close();
          else {
            pinned.current = true;
            setOpen(true);
            requestAnimationFrame(() => card.current?.focus());
          }
        }}
      >
        <svg
          className={`context-ring ${known ? '' : 'context-ring-unknown'}`}
          width="23"
          height="23"
          viewBox="0 0 32 32"
          aria-hidden="true"
        >
          <circle
            className="context-ring-track"
            cx="16"
            cy="16"
            r="11"
            fill="none"
            strokeWidth="3"
          />
          {known && (
            <circle
              className="context-ring-fill"
              cx="16"
              cy="16"
              r="11"
              fill="none"
              strokeWidth="3"
              pathLength="100"
              strokeDasharray={`${clamped} 100`}
              strokeLinecap="round"
              transform="rotate(-90 16 16)"
            />
          )}
        </svg><span className="context-percentage">{percentage}</span>
      </button>
      {open &&
        active &&
        createPortal(
          <div
            ref={card}
            id={id}
            role="dialog"
            aria-label={t('Context details')}
            tabIndex={-1}
            className="context-popover"
            data-tone={tone}
            style={{
              left: position.left,
              top: position.top,
              visibility: position.ready ? 'visible' : 'hidden',
            }}
            onPointerEnter={() => clearTimeout(timer.current)}
            onPointerLeave={leave}
            onBlur={leave}
          >
            <div className="context-popover-heading">
              <span>
                <Layers3 size={16} />
                {t('Context')}
              </span>
              <span className="context-source">
                {t(!known ? 'No report' : approximate ? 'Estimated' : 'Measured')}
              </span>
            </div>
            <div className="context-hero">
              <strong>{percentage}</strong>
              <div>
                {known ? (
                  <>
                    <span>
                      {full(used)} <i>/</i> {full(limit)}
                    </span>
                    <small>{t('tokens in context')}</small>
                  </>
                ) : (
                  <>
                    <span>{compact.format(limit)} tokens</span>
                    <small>{t('Configured capacity')}</small>
                  </>
                )}
              </div>
            </div>
            <div
              className="context-capacity-track"
              role="progressbar"
              aria-label={t('Context usage')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={known ? clamped : undefined}
              aria-valuetext={percentage}
            >
              <span style={{ width: `${clamped}%` }} />
            </div>
            {known ? (
              <>
                <div className="context-budget">
                  <div>
                    <small>{t('Available input')}</small>
                    <strong title={full(Math.max(0, limit - used - reserve))}>
                      {compact.format(Math.max(0, limit - used - reserve))}
                    </strong>
                  </div>
                  <div>
                    <small>{t('Output reserve')}</small>
                    <strong title={full(reserve)}>{compact.format(reserve)}</strong>
                  </div>
                  <div>
                    <small>{t('Capacity')}</small>
                    <strong title={full(limit)}>{compact.format(limit)}</strong>
                  </div>
                </div>
                <section className="context-response">
                  <div className="context-section-label">
                    {t('Last response')}
                    {response && <span>{t('Provider usage')}</span>}
                  </div>
                  {response ? (
                    <>
                      <div className="context-detail-row">
                        <span>{t('Input tokens')}</span>
                        <strong>{full(response.inputTokens)}</strong>
                      </div>
                      <div className="context-detail-row">
                        <span>{t('Output tokens')}</span>
                        <strong>{full(response.outputTokens)}</strong>
                      </div>
                      <div className="context-detail-row">
                        <span>{t('Cached input')}</span>
                        <strong>
                          {response.cacheReadTokens == null ? (
                            t('Not reported')
                          ) : (
                            <>
                              {full(response.cacheReadTokens)}{' '}
                              <small>
                                {numbers.format(
                                  (response.cacheReadTokens / response.inputTokens) * 100,
                                )}
                                %
                              </small>
                            </>
                          )}
                        </strong>
                      </div>
                      {response.reasoningTokens != null && (
                        <div className="context-detail-row">
                          <span>{t('Reasoning tokens')}</span>
                          <strong>{full(response.reasoningTokens)}</strong>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="context-help">
                      {t(
                        busy
                          ? 'Updating as the model responds.'
                          : usage.compactedAt
                            ? 'Context was compacted. Usage is estimated until the next response.'
                            : 'The provider did not return token usage; the current size is estimated.',
                      )}
                    </p>
                  )}
                </section>
                {estimate && estimateTotal > 0 && (
                  <section className="context-composition">
                    <div className="context-section-label">
                      {t('Request composition')}
                      <span>{t('Estimated')}</span>
                    </div>
                    <div className="context-composition-track" aria-hidden="true">
                      {(['messages', 'tools', 'system'] as const).map((key) => (
                        <span
                          key={key}
                          data-part={key}
                          style={{ width: `${(estimate[key] / estimateTotal) * 100}%` }}
                        />
                      ))}
                    </div>
                    <div className="context-composition-legend">
                      {(
                        [
                          { key: 'messages', label: 'Messages' },
                          { key: 'tools', label: 'Tool definitions' },
                          { key: 'system', label: 'System prompt' },
                        ] as const
                      ).map((item) => (
                        <div key={item.key}>
                          <span>
                            <i data-part={item.key} />
                            {t(item.label)}
                          </span>
                          <strong>≈{compact.format(estimate[item.key])}</strong>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
                <p className="context-help">
                  {t('Capacity follows model settings. Unsent drafts are not included.')}
                </p>
              </>
            ) : (
              <p className="context-empty">
                {t(
                  changed
                    ? 'Model configuration changed. Usage updates after the next request.'
                    : 'No token report yet. Usage will appear after sending a message.',
                )}
              </p>
            )}
            <div className="context-popover-footer">
              <span>
                {provider.autoCompact === false ? <Minus size={13} /> : <Check size={13} />}
                {t(provider.autoCompact === false ? 'Auto-compaction off' : 'Auto-compaction on')}
              </span>
              <button
                type="button"
                className="context-compact"
                disabled={!known || !usage.canCompact || busy || !provider.hasApiKey}
                onClick={() => {
                  close();
                  onCompact();
                }}
              >
                <Minimize2 size={13} />
                {t('Compact context')}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
