import { useEffect, useRef, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Toaster } from 'sonner';
import { ERROR_TIME } from '@/lib/toast';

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
 * Workaround for sonner 2.0.8 (`Toaster` in `sonner/dist`). The toast list's `onFocus` records the
 * element focused before the list was entered (`lastFocusedElementRef = event.relatedTarget`) and
 * uses that record twice: its `onBlur` focuses the element again whenever focus leaves the list, so
 * forward Tab through a visible toast loops back to the last control before it; and when the list
 * unmounts (the last toast closed or expired), it returns focus there, which is wanted.
 *
 * Stopping `focusin` at the toaster's own section keeps the event from React's root listener, so the
 * list's `onFocus` (its only focus handler) records nothing and leaving moves on. The record is kept
 * here instead and used only for the second case: when the last toast goes away while focus was in
 * the list and has fallen to `<body>`, focus returns to that element if it is still in the document.
 * Remove once sonner no longer returns focus on blur.
 */
function isFocusable(element: HTMLElement): boolean {
  return element.isConnected && !element.matches(':disabled') && element.closest('[inert]') === null;
}

function useFocusReturnOnlyOnClose() {
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    // The element focused before focus entered the list, while focus is (or was last) inside it.
    let cameFrom: HTMLElement | null = null;
    let inside = false;

    const onFocusIn = (event: FocusEvent) => {
      event.stopPropagation();
      if (!inside) {
        const from = event.relatedTarget;
        cameFrom = from instanceof HTMLElement && !section.contains(from) ? from : null;
        inside = true;
      }
    };
    // Focus moved to another element outside the list: nothing to return to later. (A removed
    // toast or another window gives no related target and keeps the record.)
    const onFocusOut = (event: FocusEvent) => {
      const to = event.relatedTarget;
      if (to instanceof Node && !section.contains(to)) {
        inside = false;
        cameFrom = null;
      }
    };
    const observer = new MutationObserver(() => {
      if (!inside || section.querySelector('[data-sonner-toast]')) return;
      const target = cameFrom;
      inside = false;
      cameFrom = null;
      const active = document.activeElement;
      if (target && isFocusable(target) && (active === null || active === document.body)) {
        target.focus({ preventScroll: true });
      }
    });

    section.addEventListener('focusin', onFocusIn);
    section.addEventListener('focusout', onFocusOut);
    observer.observe(section, { childList: true, subtree: true });
    return () => {
      section.removeEventListener('focusin', onFocusIn);
      section.removeEventListener('focusout', onFocusOut);
      observer.disconnect();
    };
  }, []);
  return sectionRef;
}

export function AppToaster() {
  const sectionRef = useFocusReturnOnlyOnClose();
  const { t } = useTranslation('common');
  return (
    <Toaster
      ref={sectionRef}
      richColors
      closeButton
      position="top-right"
      // At phone widths sonner stretches toasts across the top: start them below the map's top
      // control row (--parkio-phone-toast-top in styles/index.css), which they used to cover.
      mobileOffset={{ top: 'var(--parkio-phone-toast-top)' }}
      style={TOAST_TEXT_COLORS}
      // Sonner's own names are English ("Notifications", "Close toast") in every language.
      containerAriaLabel={t('toasts.region')}
      toastOptions={{
        // For a message that names no time of its own: the language loader's error (i18n/index.ts).
        duration: ERROR_TIME,
        className: 'font-sans',
        // Beside its button the text of a message would have a few letters per line on a phone with large text.
        // Sonner lets the text shrink to nothing, with a stronger selector.
        classNames: { toast: 'tight:flex-wrap', content: 'tight:!basis-[calc(100%-1.5rem)]' },
        // Sonner's own 13 px, in rem: a toast grows with the reader's text size too.
        style: { fontSize: '0.8125rem' },
        // The same for its button: 12 px in a box of 24 px.
        actionButtonStyle: { fontSize: '0.75rem', height: '1.5rem' },
        closeButtonAriaLabel: t('toasts.close'),
      }}
    />
  );
}
