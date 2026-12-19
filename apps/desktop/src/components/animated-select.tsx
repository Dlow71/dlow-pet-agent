import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { FloatingPanel } from './floating-panel';

export function AnimatedSelect({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  options: { value: string; label: string; detail?: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const search = useRef('');
  const searchTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(searchTimer.current), []);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (open) document.getElementById(`${id}-${highlight}`)?.scrollIntoView({ block: 'nearest' });
  }, [highlight, open, id]);
  const choose = (index: number) => {
    const item = options[index];
    if (item) onChange(item.value);
    setOpen(false);
    anchor.current?.focus();
  };
  return (
    <div className="animated-select">
      <button
        type="button"
        ref={anchor}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${highlight}` : undefined}
        aria-haspopup="listbox"
        data-value={value}
        disabled={disabled}
        className="select-trigger"
        onClick={() => {
          setHighlight(
            Math.max(
              0,
              options.findIndex((o) => o.value === value),
            ),
          );
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) {
            event.preventDefault();
            if (!open) {
              setOpen(true);
              setHighlight(
                Math.max(
                  0,
                  options.findIndex((o) => o.value === value),
                ),
              );
            } else if (event.key === 'Enter' || event.key === ' ') choose(highlight);
            else
              setHighlight((i) =>
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? options.length - 1
                    : Math.max(
                        0,
                        Math.min(options.length - 1, i + (event.key === 'ArrowUp' ? -1 : 1)),
                      ),
              );
          } else if (event.key === 'Tab') setOpen(false);
          else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
            clearTimeout(searchTimer.current);
            search.current += event.key.toLocaleLowerCase();
            const index = options.findIndex((o) =>
              o.label.toLocaleLowerCase().startsWith(search.current),
            );
            if (index >= 0) {
              setOpen(true);
              setHighlight(index);
            }
            searchTimer.current = setTimeout(() => {
              search.current = '';
            }, 650);
          }
        }}
      >
        <span>{options.find((o) => o.value === value)?.label ?? value}</span>
        <ChevronDown size={15} className={open ? 'rotated' : ''} />
      </button>
      <FloatingPanel
        open={open}
        anchor={anchor}
        onClose={() => setOpen(false)}
        label={label}
        width={open ? Math.max(240, anchor.current?.offsetWidth ?? 0) : undefined}
      >
        <div id={id} role="listbox" aria-label={label} className="select-options">
          {options.map((item, index) => (
            <button
              type="button"
              tabIndex={-1}
              id={`${id}-${index}`}
              key={item.value}
              role="option"
              aria-selected={item.value === value}
              className={`select-option ${highlight === index ? 'highlighted' : ''}`}
              onPointerMove={() => setHighlight(index)}
              onClick={() => choose(index)}
            >
              <span>
                {item.label}
                {item.detail && <small>{item.detail}</small>}
              </span>
              {item.value === value && <Check size={15} />}
            </button>
          ))}
        </div>
      </FloatingPanel>
    </div>
  );
}
