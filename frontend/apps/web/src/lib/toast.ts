import { toast } from 'sonner';

type ToastKind = 'success' | 'error' | 'warning' | 'info';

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
 * copy (#811). It stays until the user closes it, and one tap selects the whole text.
 */
export function showErrorWithCopyableText(message: string, text: string) {
  toast.error(message, {
    id: toastId('error', `${message}\n${text}`),
    description: text,
    duration: Infinity,
    classNames: { description: 'select-all break-all' },
  });
}

export function showWarning(message: string) {
  toast.warning(message, { id: toastId('warning', message) });
}

export function showInfo(message: string) {
  toast.info(message, { id: toastId('info', message) });
}
