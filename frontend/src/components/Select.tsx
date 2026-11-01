import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { IconCheck, IconChevronDown } from './Icons';

export interface SelectOption {
  value: string;
  label: string;
  /** Secondary line / inline text, e.g. IP address or role code. */
  hint?: string;
  disabled?: boolean;
  dot?: 'ok' | 'warn' | 'crit' | '';
}

interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  size?: 'sm' | 'md';
  variant?: 'field' | 'pill';
  icon?: ReactNode;
  title?: string;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}

/**
 * Themed replacement for the native <select>.
 *
 * The OS renders native dropdown lists with its own colours, which clashes with
 * the dark UI (light popup, unreadable options). This renders the list in-page
 * so every platform looks the same, and keeps keyboard/ARIA behaviour.
 */
export function Select({
  value,
  options,
  onChange,
  placeholder = '请选择',
  size = 'md',
  variant = 'field',
  icon,
  title,
  disabled = false,
  className = '',
  ariaLabel,
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [dropUp, setDropUp] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const current = options.find((option) => option.value === value) ?? null;
  const selectedIndex = options.findIndex((option) => option.value === value);

  const close = useCallback(() => {
    setOpen(false);
    setActive(-1);
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    const rect = rootRef.current?.getBoundingClientRect();
    if (rect) setDropUp(window.innerHeight - rect.bottom < 240);
    setOpen(true);
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
  }, [disabled, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    // Capture Escape even when focus sits outside the trigger (e.g. after a
    // programmatic click), so the menu can always be dismissed by keyboard.
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onEscape);
    };
  }, [open, close]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    node?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const choose = (option: SelectOption) => {
    if (option.disabled) return;
    onChange(option.value);
    close();
  };

  const move = (delta: number) => {
    if (options.length === 0) return;
    setActive((prev) => {
      let next = prev;
      for (let step = 0; step < options.length; step += 1) {
        next = (next + delta + options.length) % options.length;
        if (!options[next].disabled) return next;
      }
      return prev;
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        move(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        move(-1);
        break;
      case 'Home':
        event.preventDefault();
        setActive(0);
        break;
      case 'End':
        event.preventDefault();
        setActive(options.length - 1);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (options[active]) choose(options[active]);
        break;
      case 'Escape':
        event.preventDefault();
        close();
        break;
      case 'Tab':
        close();
        break;
      default:
        break;
    }
  };

  return (
    <div
      ref={rootRef}
      className={`select2 ${size} ${variant} ${open ? 'open' : ''} ${disabled ? 'is-disabled' : ''} ${className}`.trim()}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        className="select2-trigger"
        disabled={disabled}
        title={title}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => (open ? close() : openMenu())}
      >
        {icon && <span className="select2-icon">{icon}</span>}
        {current?.dot ? <span className={`dot ${current.dot}`} /> : null}
        <span className="select2-value">
          <span className="select2-label">{current?.label ?? placeholder}</span>
          {current?.hint && <span className="select2-hint">{current.hint}</span>}
        </span>
        <IconChevronDown size={14} />
      </button>

      {open && (
        <div
          ref={listRef}
          className={`select2-menu ${dropUp ? 'up' : ''}`}
          role="listbox"
          aria-label={ariaLabel ?? title}
        >
          {options.length === 0 && <div className="select2-empty">暂无可选项</div>}
          {options.map((option, index) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              data-active={index === active}
              disabled={option.disabled}
              className={`select2-option ${option.value === value ? 'selected' : ''}`}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(option)}
            >
              {option.dot ? <span className={`dot ${option.dot}`} /> : null}
              <span className="select2-option-main">
                <span className="select2-option-label">{option.label}</span>
                {option.hint && <span className="select2-option-hint">{option.hint}</span>}
              </span>
              {option.value === value && (
                <span className="select2-check"><IconCheck size={13} /></span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}