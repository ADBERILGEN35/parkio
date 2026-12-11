import { cn } from '@parkio/ui';
import { useRef, type KeyboardEvent } from 'react';

export interface ChipRadioOption<T extends string | number> {
  value: T;
  label: string;
}

export interface ChipRadioGroupProps<T extends string | number> {
  /** The group's accessible name. */
  label: string;
  options: readonly ChipRadioOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown']);
const PREVIOUS_KEYS = new Set(['ArrowLeft', 'ArrowUp']);

/**
 * A row of chips that is one radio group: the selected chip is the group's only Tab stop, and the
 * arrow keys, Home and End move to another chip and choose it, as in a native radio group. Each chip
 * is at least 44 px high, so it is easy to hit on a phone.
 */
export function ChipRadioGroup<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: ChipRadioGroupProps<T>) {
  const chips = useRef<(HTMLButtonElement | null)[]>([]);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const tabStop = selectedIndex >= 0 ? selectedIndex : 0;

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = options.length - 1;
    let next: number;
    if (NEXT_KEYS.has(event.key)) next = index === last ? 0 : index + 1;
    else if (PREVIOUS_KEYS.has(event.key)) next = index === 0 ? last : index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else return;
    event.preventDefault();
    chips.current[next]?.focus();
    const option = options[next];
    if (option && option.value !== value) onChange(option.value);
  };

  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-sm">
      {options.map((option, index) => {
        const selected = index === selectedIndex;
        return (
          <button
            key={String(option.value)}
            ref={(element) => {
              chips.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={index === tabStop ? 0 : -1}
            onClick={() => {
              if (!selected) onChange(option.value);
            }}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              'min-h-11 rounded-full px-md py-sm text-label-md',
              selected
                ? 'bg-primary-container font-semibold text-on-primary-container'
                : 'bg-surface-container font-medium text-on-surface hover:bg-surface-container-high',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
