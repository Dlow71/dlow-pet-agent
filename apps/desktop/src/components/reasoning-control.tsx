import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Brain, ChevronDown, RotateCcw, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ReasoningLevel } from '@dlow-pet/contracts';
import { FloatingPanel } from './floating-panel';

export function ReasoningControl({
  value,
  levels,
  onChange,
  disabled = false,
  saving = false,
  model,
  inline = false,
}: {
  value: ReasoningLevel;
  levels: ReasoningLevel[];
  onChange: (level: ReasoningLevel) => void | Promise<void>;
  disabled?: boolean;
  saving?: boolean;
  model?: string;
  inline?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const choices = levels.length ? levels : [value];
  const lastIndex = Math.max(0, choices.length - 1);
  const selectedIndex = Math.max(0, choices.indexOf(value));
  const [position, setPosition] = useState(selectedIndex);
  const anchor = useRef<HTMLButtonElement>(null);
  const pending = useRef(value);
  const keyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const inFlight = useRef(false);
  const dragging = useRef(false);
  const committedValue = useRef(value);
  committedValue.current = value;
  const choicesKey = choices.join(',');
  useEffect(() => {
    if (dragging.current) return;
    clearTimeout(keyTimer.current);
    setPosition(selectedIndex);
    pending.current = value;
  }, [value, choicesKey]);
  useEffect(() => () => clearTimeout(keyTimer.current), []);
  useEffect(() => {
    if (disabled) {
      setOpen(false);
      dragging.current = false;
      clearTimeout(keyTimer.current);
      pending.current = value;
      setPosition(selectedIndex);
    }
  }, [disabled, value]);
  const index = Math.min(lastIndex, Math.max(0, Math.round(position)));
  const preview = choices[index];
  const progress = lastIndex ? Math.min(lastIndex, Math.max(0, position)) / lastIndex : 0;
  const style = {
    '--reason-hue': 208 + (lastIndex ? index / lastIndex : 0) * 69,
    '--reason-position': progress,
  } as CSSProperties;
  const commit = async () => {
    clearTimeout(keyTimer.current);
    dragging.current = false;
    setPosition(Math.max(0, choices.indexOf(pending.current)));
    if (disabled || saving || inFlight.current || pending.current === committedValue.current) return;
    inFlight.current = true;
    try {
      await onChange(pending.current);
    } catch {
      pending.current = committedValue.current;
      setPosition(Math.max(0, choices.indexOf(committedValue.current)));
    } finally {
      inFlight.current = false;
    }
  };
  const change = (next: number) => {
    const bounded = Math.max(0, Math.min(lastIndex, next));
    setPosition(bounded);
    pending.current = choices[Math.round(bounded)];
  };
  const keyPosition = (key: string) => {
    switch (key) {
      case 'ArrowRight': case 'ArrowUp': return index + 1;
      case 'ArrowLeft': case 'ArrowDown': return index - 1;
      case 'Home': return 0;
      case 'End': return lastIndex;
      case 'PageUp': return index + Math.max(1, Math.round(lastIndex / 2));
      case 'PageDown': return index - Math.max(1, Math.round(lastIndex / 2));
      default: return undefined;
    }
  };
  const body = (
    <div className="reasoning-content" style={style} aria-busy={saving}>
      <div className="reasoning-heading">
        <span className="reasoning-symbol">
          <Sparkles size={17} />
        </span>
        <div>
          <strong>{t(preview)}</strong>
          <small>{model ?? t('Reasoning effort')}</small>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={t('Reset reasoning')}
          title={t('Reset reasoning')}
          disabled={disabled || saving}
          onClick={() => {
            const next = choices.includes('off') ? 'off' : choices[0];
            pending.current = next;
            commit();
          }}
        >
          <RotateCcw size={14} />
        </button>
      </div>
      <div className="reasoning-track">
        <div className="reasoning-spectrum" aria-hidden="true">
          <div className="reasoning-fill">
            {choices.map((level, i) => (
              <span
                key={level}
                style={{
                  opacity: i === index ? 1 : 0,
                  background: `linear-gradient(100deg,#2996fa,hsl(${208 + (lastIndex ? i / lastIndex : 0) * 69} 78% 64%))`,
                }}
              />
            ))}
          </div>
          <div className="reasoning-ticks">
            {choices.map((level, i) => (
              <span key={level} className={i <= position ? 'passed' : ''} />
            ))}
          </div>
        </div>
        <input
          type="range"
          aria-label={t('Reasoning effort')}
          aria-valuetext={t(preview)}
          aria-valuenow={index}
          min={0}
          max={lastIndex}
          step="any"
          value={Math.min(lastIndex, position)}
          disabled={disabled || saving || choices.length === 1}
          onChange={(e) => change(Number(e.target.value))}
          onPointerDown={() => {
            clearTimeout(keyTimer.current);
            dragging.current = true;
          }}
          onPointerUp={commit}
          onPointerCancel={() => {
            dragging.current = false;
            pending.current = value;
            setPosition(selectedIndex);
          }}
          onKeyDown={(event) => {
            const next = keyPosition(event.key);
            if (next == null) return;
            event.preventDefault();
            clearTimeout(keyTimer.current);
            change(next);
          }}
          onKeyUp={(event) => {
            if (keyPosition(event.key) != null) {
              clearTimeout(keyTimer.current);
              keyTimer.current = setTimeout(commit, 160);
            }
          }}
          onBlur={() => { if (!dragging.current) commit(); }}
        />
      </div>
      <div className="reasoning-caption">
        <span>{t('Faster')}</span>
        <span>{t('Deeper')}</span>
      </div>
    </div>
  );
  if (inline) return body;
  return (
    <div className="reasoning-control" style={style}>
      <button
        ref={anchor}
        className="reasoning-trigger"
        type="button"
        aria-label={t('Change reasoning level')}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <Brain size={14} />
        <span>{t(value)}</span>
        <ChevronDown size={12} />
      </button>
      <FloatingPanel
        open={open}
        anchor={anchor}
        onClose={() => setOpen(false)}
        label={t('Reasoning effort')}
        width={278}
        above
      >
        <div role="dialog" aria-label={t('Reasoning effort')}>
          {body}
        </div>
      </FloatingPanel>
    </div>
  );
}
