import { forwardRef, type ButtonHTMLAttributes, type MouseEvent } from 'react';
import { cn } from '../cn';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * Visual variant per the design-system button recipes:
   * - `primary` — solid Electric Blue pill (default CTA)
   * - `secondary` — tonal surface-container pill
   * - `outline` — bordered surface pill
   * - `ghost` — text-only
   * - `destructive` — solid error
   * - `destructive-soft` — tinted error
   */
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive' | 'destructive-soft';
  /**
   * The press is being answered. Use this and not `disabled` for a button that takes itself out of use: a focused
   * button that becomes disabled drops the keyboard focus to the page, where it stays when the button is back. A busy
   * one keeps it, is announced as busy and swallows the next press, also the one that Enter in a field of its form
   * makes. `aria-disabled` alone does the same for a button with nothing to do just now.
   */
  busy?: boolean;
}

/** As if the button were disabled: its form is not sent, and nothing around it takes the press for its own. */
function swallow(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

const VARIANT_CLASSES: Record<NonNullable<ButtonProps['variant']>, string> = {
  primary: 'bg-primary text-on-primary shadow-sm hover:bg-primary/90 hover:shadow-md',
  secondary: 'bg-surface-container text-on-surface hover:bg-surface-container-high',
  outline: 'border border-outline-variant bg-surface text-on-surface hover:bg-surface-container',
  ghost: 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface',
  destructive: 'bg-error text-on-error shadow-sm hover:opacity-90',
  'destructive-soft': 'bg-error-container/50 text-error hover:bg-error-container',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', busy = false, className, children, type = 'button', ...props },
  ref,
) {
  const unavailable = busy || String(props['aria-disabled']) === 'true';
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex min-h-11 items-center justify-center gap-sm rounded-full px-lg py-sm text-label-md',
        // A contrast theme takes the fill away: without an edge the button would read as text.
        'forced-colors:border',
        'transition-all duration-std motion-safe:active:scale-95',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
        'disabled:cursor-not-allowed disabled:opacity-60 motion-safe:disabled:active:scale-100',
        'aria-disabled:cursor-not-allowed aria-disabled:opacity-60 motion-safe:aria-disabled:active:scale-100',
        VARIANT_CLASSES[variant],
        className,
      )}
      {...props}
      {...(busy && { 'aria-busy': true })}
      {...(unavailable && { 'aria-disabled': true, onClick: swallow })}
    >
      {children}
    </button>
  );
});
