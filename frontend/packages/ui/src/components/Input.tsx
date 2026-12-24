import { forwardRef, useId, type InputHTMLAttributes } from 'react';
import { cn } from '../cn';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
}

/**
 * V2 design-system text input: a field on a `surface` background with a soft shadow. Its fill is the page's
 * own colour, so the edge is what shows where to type. The edge is a border, which a contrast theme keeps (it
 * drops shadows, and a ring is one); with the focus in the field it is a 2px primary line.
 */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, error, id, className, ...props },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? label?.toLowerCase().replace(/\s+/g, '-') ?? generatedId;
  const errorId = `${inputId}-error`;
  return (
    <label className="flex flex-col gap-xs">
      {label ? (
        <span className="text-label-sm font-medium text-on-surface-variant">{label}</span>
      ) : null}
      <input
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : props['aria-describedby']}
        className={cn(
          'w-full rounded-lg border bg-surface px-md py-sm text-body-md text-on-surface shadow-sm',
          'placeholder:text-outline transition-shadow duration-std',
          'focus:outline-none focus:ring-1',
          error ? 'border-error focus:ring-error' : 'border-control-border focus:border-primary focus:ring-primary',
          className,
        )}
        {...props}
      />
      {error ? (
        <span id={errorId} role="alert" className="text-label-sm text-error">
          {error}
        </span>
      ) : null}
    </label>
  );
});
