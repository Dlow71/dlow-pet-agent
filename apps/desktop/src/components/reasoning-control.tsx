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
  model,
  inline = false,
}: {
  value: ReasoningLevel;
  levels: ReasoningLevel[];
  onChange: (level: ReasoningLevel) => void;
  disabled?: boolean;
  model?: string;
  inline?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(value);
  const anchor = useRef<HTMLButtonElement>(null);
  const pending = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(timer.current);
    setPreview(value);
    pending.current = value;
  }, [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (disabled) {
      setOpen(false);
      clearTimeout(timer.current);
      pending.current = value;
      setPreview(value);
    }
  }, [disabled, value]);
  const choices = levels.length ? levels : [value];
  const index = Math.max(0, choices.indexOf(preview));
  const progress = choices.length > 1 ? index / (choices.length - 1) : 0;
  const style = {
    '--reason-hue': 208 + progress * 69,
    '--reason-progress': `${progress * 100}%`,
    '--reason-glow': progress * 0.24,
  } as CSSProperties;
  const commit = () => {
    clearTimeout(timer.current);
    if (!disabled && pending.current !== value) onChange(pending.current);
  };
  const change = (index: number) => {
    const level = choices[index];
    setPreview(level);
    pending.current = level;
    clearTimeout(timer.current);
    timer.current = setTimeout(commit, 220);
  };
  const body = (
    <div className="reasoning-content" style={style}>
      <div className="reasoning-heading">
        <span className="reasoning-symbol">
          <Sparkles size={17} />
        </span>
        <div>
          <strong key={preview}>{t(preview)}</strong>
          <small>{model ?? t('Reasoning effort')}</small>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={t('Reset reasoning')}
          title={t('Reset reasoning')}
          disabled={disabled}
          onClick={() => {
            clearTimeout(timer.current);
            const next = choices.includes('off') ? 'off' : choices[0];
            setPreview(next);
            pending.current = next;
            onChange(next);
          }}
        >
          <RotateCcw size={14} />
        </button>
      </div>
      <div className="reasoning-track">
        <div className="reasoning-spectrum">
          {choices.map((level, i) => (
            <span
              key={level}
              style={{
                opacity: i === index ? 1 : 0,
                background: `linear-gradient(105deg,#2469bb,hsl(${208 + (choices.length > 1 ? i / (choices.length - 1) : 0) * 69} 70% 61%) 65%,hsl(${208 + (choices.length > 1 ? i / (choices.length - 1) : 0) * 69} 84% 77%))`,
              }}
            />
          ))}
        </div>
        <div className="reasoning-dust" aria-hidden="true" />
        <input
          type="range"
          aria-label={t('Reasoning effort')}
          aria-valuetext={t(preview)}
          min={0}
          max={Math.max(0, choices.length - 1)}
          step={1}
          value={index}
          disabled={disabled || choices.length === 1}
          onChange={(e) => change(Number(e.target.value))}
          onPointerUp={commit}
          onBlur={commit}
        />
      </div>
      <div className="reasoning-ticks" aria-hidden="true">
        {choices.map((level, i) => (
          <span key={level} className={i === index ? 'selected' : ''} title={t(level)} />
        ))}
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
