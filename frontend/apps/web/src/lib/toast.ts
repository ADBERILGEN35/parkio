import { toast, type ExternalToast } from 'sonner';

type ToastKind = 'success' | 'error' | 'warning' | 'info' | 'copyable';

function toastId(kind: ToastKind, message: string) {
  return `${kind}:${message}`;
}

export function showSuccess(message: string) {
  toast.success(message, { id: toastId('success', message) });
}

export function showError(message: string) {
  toast.error(message, { id: toastId('error', message) });
}

/**
 * An error with text the user has to copy by hand, such as a link the app could neither share nor
 * copy (#811). It stays until the user closes it or the account's session ends in this tab (see
 * {@link dismissCopyableTexts}), and one tap selects the whole text.
 */
export function showErrorWithCopyableText(message: string, text: string) {
  toast.error(message, {
    id: toastId('copyable', `${message}\n${text}`),
    description: text,
    duration: Infinity,
    classNames: { description: 'select-all break-all' },
  });
}

/** Takes every text to copy off the screen, and leaves the other messages: it belongs to one account. */
export function dismissCopyableTexts() {
  for (const { id } of toast.getToasts()) {
    if (String(id).startsWith(toastId('copyable', ''))) toast.dismiss(id);
  }
}

/**
 * An error that only a reload of the page fixes, such as a file of the app that a release replaced
 * since the page loaded. It stays until the user reloads or closes it; the reload is offered, never
 * done by itself, since the page may hold what the user typed.
 */
export function showErrorWithReload(message: string, reloadLabel: string) {
  toast.error(message, {
    id: toastId('error', message),
    duration: Infinity,
    action: { label: reloadLabel, onClick: () => window.location.reload() },
  });
}

export function showWarning(message: string) {
  toast.warning(message, { id: toastId('warning', message) });
}

/** With `more`, a second line and a button, it stays longer: there has to be time to read and press. */
export function showInfo(message: string, more?: Pick<ExternalToast, 'description' | 'action'>) {
  toast.info(message, { id: toastId('info', message), ...(more && { ...more, duration: 10_000 }) });
}

/** Takes an info off the screen before its time, once what it says or offers no longer fits. */
export function dismissInfo(message: string) {
  toast.dismiss(toastId('info', message));
}
