import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input } from '@parkio/ui';

/** auth-service stores an admin action's reason in 512 characters. */
export const ADMIN_REASON_MAX_LENGTH = 512;

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Puts the keyboard on the dialog's first field, or on `cancel` when it has none. */
function focusStart(panel: HTMLElement | null, cancel: HTMLElement | null) {
  (panel?.querySelector<HTMLElement>('input, select, textarea') ?? cancel)?.focus();
}

interface AdminConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  reasonRequired?: boolean;
  /** Fields that only this action has, between the description and the buttons. */
  children?: ReactNode;
  /** One of these fields still needs an answer: nothing can be confirmed yet. */
  incomplete?: boolean;
  busy?: boolean;
  /** Why the last attempt failed, shown in the dialog; the typed reason stays for a retry. */
  error?: ReactNode;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}

/** Modal confirmation for high-impact admin actions; reason is required by default. */
export function AdminConfirmDialog({ open, ...dialog }: AdminConfirmDialogProps) {
  // Mounted only while open, so every action starts with an empty reason. Kept mounted,
  // the reason typed for one action would be prefilled, and recorded, for the next one.
  if (!open) return null;
  return <OpenAdminConfirmDialog {...dialog} />;
}

function OpenAdminConfirmDialog({
  title,
  description,
  confirmLabel,
  reasonRequired = true,
  children,
  incomplete = false,
  busy = false,
  error,
  onCancel,
  onConfirm,
}: Omit<AdminConfirmDialogProps, 'open'>) {
  const { t } = useTranslation('admin');
  const titleId = useId();
  const descriptionId = useId();
  const reasonId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Set on the click itself: a second click before React renders `busy` sends nothing.
  const sending = useRef(false);
  const wasBusy = useRef(false);
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!busy) {
      sending.current = false;
      // The request failed and the dialog stays.
      if (wasBusy.current) focusStart(panelRef.current, cancelRef.current);
    }
    wasBusy.current = busy;
  }, [busy]);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    focusStart(panelRef.current, cancelRef.current);
    return () => previouslyFocused?.focus?.();
  }, []);

  const complete = !incomplete && (!reasonRequired || reason.trim().length >= 3);

  const cancel = () => {
    if (!busy) onCancel();
  };

  const confirm = () => {
    if (busy || !complete || sending.current) return;
    sending.current = true;
    onConfirm(reason.trim());
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      return;
    }
    if (event.key !== 'Tab' || !panelRef.current) return;
    const focusable = panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE);
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    // A click on the dialog's text focuses the panel itself: Shift+Tab from there wraps too.
    const atStart = document.activeElement === first || document.activeElement === panelRef.current;
    if (event.shiftKey && atStart) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    // Above the bottom navigation (z-50), and clear of it on a phone, so both buttons can be tapped.
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 p-md pb-[calc(var(--parkio-mobile-nav-offset,4rem)+0.5rem)] sm:items-center sm:pb-md"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="max-h-full w-full max-w-md overflow-y-auto rounded-lg bg-surface p-lg shadow-deep"
      >
        <h2 id={titleId} className="m-0 break-words text-title-lg text-on-surface">
          {title}
        </h2>
        <div id={descriptionId} className="mt-sm break-words text-body-md text-on-surface-variant">
          {description}
        </div>
        {children ? <div className="mt-md">{children}</div> : null}
        {reasonRequired ? (
          <div className="mt-md">
            <Input
              id={reasonId}
              label={t('confirm.reasonLabel')}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  confirm();
                }
              }}
              placeholder={t('confirm.reasonPlaceholder')}
              maxLength={ADMIN_REASON_MAX_LENGTH}
              required
              aria-required="true"
              // Not disabled while the request runs, nor are the buttons: the keyboard stays in the dialog.
              readOnly={busy}
            />
          </div>
        ) : null}
        {error ? <div className="mt-md">{error}</div> : null}
        <div className="mt-lg flex flex-col-reverse gap-sm sm:flex-row sm:justify-end">
          <Button ref={cancelRef} type="button" variant="ghost" aria-disabled={busy} onClick={cancel}>
            {t('common.cancel')}
          </Button>
          <Button type="button" variant="primary" disabled={!complete} busy={busy} onClick={confirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
