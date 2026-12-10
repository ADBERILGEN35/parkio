import { Button, Icon } from '@parkio/ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiErrorAlert, type ApiErrorMapper } from './ApiErrorAlert';
import { focusPageContent } from './routeFocus';

export interface RetryableErrorAlertProps {
  error: unknown;
  /** Optional friendly wording for expected, page-specific failures. */
  mapper?: ApiErrorMapper;
  /** Message for an error that is not a ParkioApiError; defaults to `errors:common.generic`. */
  fallback?: string;
  /**
   * Asks again, for example a query's `refetch`. It may return a promise: the button waits for
   * it. A retry that throws or rejects leaves the alert in place and announces it again.
   */
  onRetry: () => unknown;
  /** Whether the read is being asked again, for example a query's `isFetching`. */
  retrying: boolean;
}

/**
 * How long the button waits for a retry before it may be pressed again. A read that never settles
 * (a request the browser holds, a `retrying` flag nobody resets) must not leave the only way to
 * recover inert for good.
 */
export const RETRY_WAIT_LIMIT_MS = 20_000;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

const HEADINGS = 'h1, h2, h3, h4, h5, h6';

/** The heading of the region the alert sits in: the closest heading before it. */
function regionHeading(alert: HTMLElement): HTMLElement | null {
  for (let region = alert.parentElement; region; region = region.parentElement) {
    const before = [...region.querySelectorAll<HTMLElement>(HEADINGS)].filter(
      (heading) =>
        !alert.contains(heading) &&
        (heading.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    );
    if (before.length > 0) return before[before.length - 1];
  }
  return null;
}

/** Marks a heading this alert focused when it went away, until the heading loses the focus. */
const RETRY_FOCUS = 'data-retry-focus';

function focusHeading(heading: HTMLElement) {
  const addedTabIndex = !heading.hasAttribute('tabindex');
  if (addedTabIndex) heading.setAttribute('tabindex', '-1');
  heading.setAttribute(RETRY_FOCUS, '');
  heading.addEventListener(
    'blur',
    () => {
      heading.removeAttribute(RETRY_FOCUS);
      if (addedTabIndex) heading.removeAttribute('tabindex');
    },
    { once: true },
  );
  heading.focus({ preventScroll: true });
}

/**
 * A failed read with a way to ask again: without it a failed list stays failed until a filter
 * changes or the page is reloaded.
 *
 * - The button stays focusable while the read runs (`aria-disabled`, not `disabled`): a focused
 *   button that becomes disabled drops the keyboard to the page.
 * - "Trying again" is announced while the read runs, and the alert again when it fails again:
 *   the text would otherwise be the same and say nothing.
 * - A page that has nothing to show yet replaces the alert with its loading state while it asks
 *   again, and a page whose read succeeded replaces it with the content. If the alert held the
 *   focus, the focus moves to the heading of its region (the page's main content when there is
 *   none); when the read fails again, the new alert takes it back to its button.
 * - A retry that throws or rejects counts as a failed retry. A retry still running after
 *   RETRY_WAIT_LIMIT_MS no longer holds the button.
 */
export function RetryableErrorAlert({ error, mapper, fallback, onRetry, retrying }: RetryableErrorAlertProps) {
  const { t } = useTranslation('common');
  const containerRef = useRef<HTMLDivElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  // Bumped when a retry ends while the alert is still shown: a new alert element is announced.
  const [failedRetries, setFailedRetries] = useState(0);
  // The promise the last press got from onRetry has not settled yet.
  const [pending, setPending] = useState(false);
  // Presses so far: each one starts the wait limit again.
  const [presses, setPresses] = useState(0);
  // Only the last press's promise ends the wait: an earlier one settling late changes nothing.
  const lastPress = useRef(0);
  const [overdue, setOverdue] = useState(false);
  const waiting = retrying || pending;
  const busy = waiting && !overdue;
  const wasWaiting = useRef(waiting);

  useEffect(() => {
    if (wasWaiting.current && !waiting) setFailedRetries((count) => count + 1);
    wasWaiting.current = waiting;
  }, [waiting]);

  useEffect(() => {
    setOverdue(false);
    if (!waiting) return undefined;
    const timer = window.setTimeout(() => setOverdue(true), RETRY_WAIT_LIMIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, presses]);

  const retry = () => {
    if (busy) return;
    setPresses((count) => count + 1);
    const press = ++lastPress.current;
    let result: unknown;
    try {
      result = onRetry();
    } catch {
      setFailedRetries((count) => count + 1);
      return;
    }
    if (!isThenable(result)) return;
    setPending(true);
    // A rejection ends the wait like a failed read: the alert stays and is announced again.
    Promise.resolve(result)
      .catch(() => undefined)
      .finally(() => {
        if (lastPress.current === press) setPending(false);
      });
  };

  useLayoutEffect(() => {
    const container = containerRef.current;
    // Back after a retry that failed: the focus waits on the heading the last alert gave it to.
    const waiting = container ? regionHeading(container) : null;
    if (waiting && waiting === document.activeElement && waiting.hasAttribute(RETRY_FOCUS)) {
      retryRef.current?.focus();
    }
    return () => {
      // Runs before the alert leaves the document: was the keyboard on it?
      if (!container || !container.contains(document.activeElement)) return;
      const heading = regionHeading(container);
      window.setTimeout(() => {
        // Focus that already went somewhere else (the page moved it) stays there.
        const active = document.activeElement;
        if (active && active !== document.body && active.isConnected) return;
        if (heading?.isConnected) focusHeading(heading);
        else focusPageContent();
      }, 0);
    };
  }, []);

  return (
    <div ref={containerRef} className="flex flex-col items-start gap-sm">
      <div key={failedRetries} className="w-full">
        <ApiErrorAlert error={error} mapper={mapper} fallback={fallback} />
      </div>
      <Button
        ref={retryRef}
        type="button"
        variant="secondary"
        className="aria-disabled:opacity-60"
        aria-disabled={busy}
        aria-busy={busy}
        onClick={retry}
      >
        <Icon name="refresh" className="text-[16px] leading-none" />
        {t('actions.retry')}
      </Button>
      <p role="status" className="m-0 text-label-sm text-on-surface-variant empty:sr-only">
        {busy ? t('actions.retrying') : ''}
      </p>
    </div>
  );
}
