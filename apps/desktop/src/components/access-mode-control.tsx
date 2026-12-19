import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown, LoaderCircle, Shield, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AccessMode } from '@dlow-pet/contracts';
import type { Host } from '../use-host';
import { FloatingPanel } from './floating-panel';
import './access-mode.css';

const options = [
  {
    value: 'default',
    label: 'Default permissions',
    detail: 'Follow each project’s command settings.',
    icon: Shield,
  },
  {
    value: 'full',
    label: 'Full access',
    detail:
      'Read and edit local files, run commands and access the network without asking each time. Uses your OS permissions.',
    icon: ShieldAlert,
  },
] as const;

export function AccessModeControl({
  host,
  disabled = false,
  above = false,
}: {
  host: Host;
  disabled?: boolean;
  above?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const mode = host.state?.settings.accessMode ?? 'default';
  const busy = ['running', 'starting'].includes(host.state?.run?.status ?? '');
  const unavailable = disabled || busy || pending;
  const selected = options.find((option) => option.value === mode) ?? options[0];
  const Icon = selected.icon;
  useEffect(() => {
    if (disabled || busy) setOpen(false);
  }, [disabled, busy]);
  useEffect(() => {
    if (!open) return;
    let frame: number;
    const focus = () => {
      const item = menu.current?.querySelector<HTMLElement>('[aria-checked="true"]');
      if (!item || getComputedStyle(item).visibility === 'hidden' || item.closest('[inert]')) {
        frame = requestAnimationFrame(focus);
        return;
      }
      item.focus();
    };
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const select = async (next: AccessMode) => {
    if (unavailable) return;
    if (next === mode) {
      setOpen(false);
      anchor.current?.focus();
      return;
    }
    setPending(true);
    setError('');
    try {
      await host.act('set_access_mode', { mode: next });
      setOpen(false);
      requestAnimationFrame(() => anchor.current?.focus());
    } catch (error) {
      setError(String(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="access-mode-control" data-mode={mode}>
      <button
        ref={anchor}
        type="button"
        className="access-mode-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={`${t('Access mode')}: ${t(selected.label)}`}
        disabled={unavailable}
        title={
          busy ? t('Wait for the current task before changing access mode') : t(selected.detail)
        }
        onClick={() => {
          setError('');
          setOpen((value) => !value);
        }}
      >
        {pending ? <LoaderCircle size={14} className="spin" /> : <Icon size={14} />}
        <span>{t(selected.label)}</span>
        <ChevronDown size={12} />
      </button>
      <FloatingPanel
        open={open}
        anchor={anchor}
        onClose={() => setOpen(false)}
        label={t('Access mode')}
        width={364}
        above={above}
        align={above ? 'start' : 'end'}
        gap={10}
      >
        <div
          ref={menu}
          id={id}
          className="access-mode-menu"
          role="menu"
          aria-label={t('Access mode')}
          onKeyDown={(event) => {
            const items = [
              ...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ??
                []),
            ];
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? items.length - 1
                  : event.key === 'ArrowDown'
                    ? (index + 1) % items.length
                    : event.key === 'ArrowUp'
                      ? (index + items.length - 1) % items.length
                      : -1;
            if (next >= 0) {
              event.preventDefault();
              items[next]?.focus();
            }
            if (event.key === 'Tab') setOpen(false);
          }}
        >
          <div className="access-mode-heading">{t('Access mode')}</div>
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              data-mode={option.value}
              aria-checked={mode === option.value}
              disabled={pending}
              onClick={() => void select(option.value)}
            >
              <option.icon size={18} />
              <span>
                <strong>{t(option.label)}</strong>
                <small>{t(option.detail)}</small>
              </span>
              {mode === option.value && <Check size={16} className="access-mode-check" />}
            </button>
          ))}
          {error && (
            <p className="access-mode-error" role="alert">
              {t(error)}
            </p>
          )}
        </div>
      </FloatingPanel>
    </div>
  );
}
