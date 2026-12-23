import { Input, cn, type InputProps } from '@parkio/ui';
import { forwardRef, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

export type PasswordInputProps = Omit<InputProps, 'type'>;

/**
 * A password field whose characters can be shown while typing (E2E-WA-12). The control sits at the
 * end of the field and points at it with `aria-controls`. It shows "Show" / "Hide", and its name adds
 * the field's label as visually hidden text ("Show (Password)"), so the two controls of a form are told
 * apart in a list of buttons. Its text is its own: the field's label still names only the field.
 *
 * The control is placed over `Input`'s field: below the label line and centred in the field, at 22 px
 * with a label and 4.5 px without one. The text sizes count in rem and the paddings in px, so it stays
 * there at every text size.
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(function PasswordInput(
  { id, className, label, ...props },
  ref,
) {
  const { t } = useTranslation('common');
  const generatedId = useId();
  // The id `Input` gives its field when none is passed, so the field keeps the id it had.
  const inputId = id ?? label?.toLowerCase().replace(/\s+/g, '-') ?? generatedId;
  const [visible, setVisible] = useState(false);
  const controlRef = useRef<HTMLButtonElement>(null);

  // Hidden again when its form is sent: the browser then never keeps the password as plain text in
  // its form history, and a password manager sees a password field.
  useEffect(() => {
    const form = controlRef.current?.form;
    if (!form) return undefined;
    const hide = () => setVisible(false);
    form.addEventListener('submit', hide);
    return () => form.removeEventListener('submit', hide);
  }, []);

  return (
    <div className="relative">
      <Input
        ref={ref}
        id={inputId}
        label={label}
        type={visible ? 'text' : 'password'}
        // Typed characters stop short of the control.
        className={cn('pr-20', className)}
        {...props}
      />
      <button
        ref={controlRef}
        type="button"
        aria-controls={inputId}
        onClick={() => setVisible((shown) => !shown)}
        className={cn(
          'absolute right-xs flex h-7 min-w-11 items-center justify-center rounded-full px-sm',
          'text-label-md text-primary transition-colors hover:bg-surface-container',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
          label ? 'top-[calc(0.625rem+12px)]' : 'top-[calc(8px-0.21875rem)]',
        )}
      >
        {visible ? t('actions.hide') : t('actions.show')}
        {label ? <span className="sr-only"> ({label})</span> : null}
      </button>
    </div>
  );
});
