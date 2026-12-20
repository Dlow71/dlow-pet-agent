import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Brain, ChevronDown, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ReasoningLevel } from '@dlow-pet/contracts';
import { FloatingPanel } from './floating-panel';
import './reasoning-control.css';
import {
  activeReasoningLevels,
  defaultReasoning,
  isReasoningOff,
} from '../../../../packages/contracts/src/model-rules';

const descriptions: Record<ReasoningLevel, string> = {
  off: 'Direct answers without extended reasoning.',
  minimal: 'A quick check before answering.',
  low: 'Light reasoning for everyday tasks.',
  medium: 'A balance of speed and depth.',
  high: 'More time for difficult problems.',
  xhigh: 'Deeper reasoning for complex work.',
  max: 'The most thorough reasoning available.',
};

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
  const choices = activeReasoningLevels(levels);
  const label = (level: string) => t(level === 'enabled' ? 'high' : level);
  const lastIndex = Math.max(0, choices.length - 1);
  const selectedIndex = Math.max(0, choices.indexOf(value));
  const [previewIndex, setPreviewIndex] = useState(selectedIndex);
  const anchor = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const position = useRef(selectedIndex);
  const pending = useRef(value);
  const keyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const frame = useRef<number | null>(null);
  const dragging = useRef(false);
  const inFlight = useRef(false);
  const committed = useRef(value);
  committed.current = value;
  const choicesKey = choices.join(',');
  const preview = choices[Math.min(lastIndex, previewIndex)] ?? value;
  const valid = choices.includes(value);
  const filled = (valid || dragging.current) && !isReasoningOff(preview);
  const cancelFrame = () => {
    if (frame.current != null) cancelAnimationFrame(frame.current);
    frame.current = null;
  };
  const paint = (next: number) => {
    if (fill.current) fill.current.style.transform = `scaleX(${lastIndex ? next / lastIndex : 0})`;
  };
  const setPosition = (next: number) => {
    const bounded = Math.min(lastIndex, Math.max(0, next));
    position.current = bounded;
    if (input.current) input.current.value = String(bounded);
    paint(bounded);
    setPreviewIndex(Math.round(bounded));
  };
  const restore = () => {
    clearTimeout(keyTimer.current);
    cancelFrame();
    dragging.current = false;
    if (content.current) content.current.dataset.dragging = 'false';
    pending.current = committed.current;
    setPosition(Math.max(0, choices.indexOf(committed.current)));
  };
  useLayoutEffect(() => {
    restore();
  }, [value, choicesKey, open, model, inline]);
  useEffect(
    () => () => {
      clearTimeout(keyTimer.current);
      cancelFrame();
    },
    [],
  );
  useEffect(() => {
    if (disabled) {
      setOpen(false);
      restore();
    }
  }, [disabled]);

  const change = (next: number, native = false) => {
    if (disabled || saving) return;
    const bounded = Math.min(lastIndex, Math.max(0, next));
    position.current = bounded;
    const level = Math.round(bounded);
    if (pending.current !== choices[level]) {
      pending.current = choices[level];
      setPreviewIndex(level);
    }
    if (!native && input.current) input.current.value = String(bounded);
    // Native range movement is immediate. Only the small label changes in React;
    // Update the fill transform at most once per frame, without measuring layout.
    if (frame.current == null)
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        paint(position.current);
      });
  };
  const commit = async () => {
    clearTimeout(keyTimer.current);
    cancelFrame();
    dragging.current = false;
    if (content.current) content.current.dataset.dragging = 'false';
    const next = pending.current;
    setPosition(Math.max(0, choices.indexOf(next)));
    if (disabled || saving || inFlight.current || next === committed.current) return;
    inFlight.current = true;
    try {
      await onChange(next);
    } catch {
      restore();
    } finally {
      inFlight.current = false;
    }
  };
  const keyPosition = (key: string) => {
    const index = Math.round(position.current);
    switch (key) {
      case 'ArrowRight':
      case 'ArrowUp':
        return index + 1;
      case 'ArrowLeft':
      case 'ArrowDown':
        return index - 1;
      case 'Home':
        return 0;
      case 'End':
        return lastIndex;
      case 'PageUp':
        return index + Math.max(1, Math.round(lastIndex / 2));
      case 'PageDown':
        return index - Math.max(1, Math.round(lastIndex / 2));
      default:
        return undefined;
    }
  };
  const body = (
    <div ref={content} className="reasoning-content" aria-busy={saving}>
      <div className="reasoning-heading">
        <span className="reasoning-symbol">
          <Brain size={17} />
        </span>
        <div>
          <strong>{t('Reasoning effort')}</strong>
          <small title={model}>{model ?? t('Adjust how deeply the model thinks.')}</small>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={t('Reset reasoning')}
          title={t('Reset reasoning')}
          disabled={disabled || saving}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            change(Math.max(0, choices.indexOf(defaultReasoning(choices))));
            void commit();
          }}
        >
          <RotateCcw size={14} />
        </button>
      </div>
      <div className="reasoning-selection">
        <span>{valid || dragging.current ? label(preview) : '—'}</span>
        <small>
          {t(
            descriptions[preview === 'enabled' ? 'high' : preview] ??
              'Adjust how deeply the model thinks.',
          )}
        </small>
      </div>
      {choices.length > 1 && (
        <div className="reasoning-track" data-filled={filled}>
          <div className="reasoning-spectrum" aria-hidden="true" key={`${model}:${choicesKey}`}>
            <div className="reasoning-fill" ref={fill} />
            <div className="reasoning-ticks">
              {choices.map((level, i) => (
                <span key={level} className={filled && i <= previewIndex ? 'passed' : undefined} />
              ))}
            </div>
          </div>
          <input
            ref={input}
            type="range"
            aria-label={t('Reasoning effort')}
            aria-valuetext={valid || dragging.current ? label(preview) : '—'}
            aria-valuenow={Math.min(lastIndex, previewIndex)}
            min={0}
            max={lastIndex}
            step="any"
            defaultValue={selectedIndex}
            aria-disabled={disabled || saving}
            onChange={(event) => {
              if (disabled || saving) {
                event.currentTarget.value = String(position.current);
                return;
              }
              change(Number(event.target.value), true);
              if (!dragging.current) void commit();
            }}
            onPointerDown={(event) => {
              if (disabled || saving || !event.isPrimary || event.button !== 0) {
                event.preventDefault();
                return;
              }
              clearTimeout(keyTimer.current);
              dragging.current = true;
              if (content.current) content.current.dataset.dragging = 'true';
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerUp={(event) => {
              if (!dragging.current) return;
              pending.current = choices[Math.round(Number(event.currentTarget.value))];
              void commit();
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={restore}
            onLostPointerCapture={() => {
              if (dragging.current) restore();
            }}
            onKeyDown={(event) => {
              if ((disabled || saving) && !['Tab', 'Escape'].includes(event.key)) {
                event.preventDefault();
                return;
              }
              const next = keyPosition(event.key);
              if (next == null) return;
              event.preventDefault();
              clearTimeout(keyTimer.current);
              change(next);
            }}
            onKeyUp={(event) => {
              if (keyPosition(event.key) != null) {
                clearTimeout(keyTimer.current);
                keyTimer.current = setTimeout(() => void commit(), 160);
              }
            }}
            onBlur={() => {
              if (!dragging.current) void commit();
            }}
          />
        </div>
      )}
      {choices.length > 1 && (
        <div className="reasoning-caption">
          <span>{t('Faster')}</span>
          <span>{t('Deeper')}</span>
        </div>
      )}
    </div>
  );
  if (!choices.length) return null;
  if (inline) return body;
  return (
    <div className="reasoning-control">
      <button
        ref={anchor}
        className="reasoning-trigger"
        type="button"
        aria-label={t('Change reasoning level')}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        <Brain size={14} />
        <span>{label(value)}</span>
        <ChevronDown size={12} />
      </button>
      <FloatingPanel
        open={open}
        anchor={anchor}
        onClose={() => {
          if (dragging.current) restore();
          setOpen(false);
        }}
        label={t('Reasoning effort')}
        width={320}
        above
        className="reasoning-floating"
      >
        <div role="dialog" aria-label={t('Reasoning effort')}>
          {body}
        </div>
      </FloatingPanel>
    </div>
  );
}
