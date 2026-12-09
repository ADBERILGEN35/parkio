import { useEffect, useRef, type CSSProperties } from 'react';
import { Toaster } from 'sonner';

/**
 * Sonner's light rich-colour text is below WCAG AA (4.5:1) on its own backgrounds: success 4.29,
 * info 4.35, warning 3.07, error 4.36 (CL-F30, measured in Chromium). The app's semantic colours pass
 * on the same backgrounds (6.14, 6.50, 6.76 and 5.84). Set on the toaster element itself, these
 * override the values sonner's injected stylesheet gives that element.
 */
export const TOAST_TEXT_COLORS = {
  '--success-text': 'rgb(var(--color-secondary))',
  '--info-text': 'rgb(var(--color-primary))',
  '--warning-text': 'rgb(var(--color-tertiary))',
  '--error-text': 'rgb(var(--color-error))',
} as CSSProperties;

/**
 * Workaround for sonner 2.0.8 (`Toaster` in `sonner/dist`): the toast list's `onFocus` records the
 * element focused before the list was entered (`lastFocusedElementRef = event.relatedTarget`), and
 * its `onBlur` focuses that element again when focus leaves the list. Forward Tab through a visible
 * toast therefore loops back to the last control before it, and never reaches what follows. Stopping
 * `focusin` at the toaster's own section keeps it from React's root listener, so the list's
 * `onFocus` (sonner's only focus handler there) never records an element and leaving moves on.
 * Toasts stay reachable; close, Escape, swipe, hover pause and the live region do not use it.
 * Remove once sonner no longer returns focus on blur.
 */
function useNoFocusReturn() {
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const stop = (event: FocusEvent) => event.stopPropagation();
    section.addEventListener('focusin', stop);
    return () => section.removeEventListener('focusin', stop);
  }, []);
  return sectionRef;
}

export function AppToaster() {
  const sectionRef = useNoFocusReturn();
  return (
    <Toaster
      ref={sectionRef}
      richColors
      closeButton
      position="top-right"
      style={TOAST_TEXT_COLORS}
      toastOptions={{
        duration: 4500,
        className: 'font-sans',
      }}
    />
  );
}
