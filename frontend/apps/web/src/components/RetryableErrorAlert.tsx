import { Button, Icon } from '@parkio/ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FriendlyApiErrorMessage, type ApiErrorMapper } from './FriendlyApiErrorMessage';
import { focusPageContent } from './routeFocus';

export interface RetryableErrorAlertProps {
  error: unknown;
  /** Optional friendly wording for expected, page-specific failures. */
  mapper?: ApiErrorMapper;
  /** Asks again, for example a query's `refetch`. */
  onRetry: () => unknown;
  /** Whether the read is being asked again, for example a query's `isFetching`. */
  retrying: boolean;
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
 */
export function RetryableErrorAlert({ error, mapper, onRetry, retrying }: RetryableErrorAlertProps) {
  const { t } = useTranslation('common');
  const containerRef = useRef<HTMLDivElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  // Bumped when a retry ends while the alert is still shown: a new alert element is announced.
  const [failedRetries, setFailedRetries] = useState(0);
  const wasRetrying = useRef(retrying);

  useEffect(() => {
    if (wasRetrying.current && !retrying) setFailedRetries((count) => count + 1);
    wasRetrying.current = retrying;
  }, [retrying]);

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
        <FriendlyApiErrorMessage error={error} mapper={mapper} />
      </div>
      <Button
        ref={retryRef}
        type="button"
        variant="secondary"
        className="aria-disabled:opacity-60"
        aria-disabled={retrying}
        aria-busy={retrying}
        onClick={() => {
          if (retrying) return;
          void onRetry();
        }}
      >
        <Icon name="refresh" className="text-[16px] leading-none" />
        {t('actions.retry')}
      </Button>
      <p role="status" className="m-0 text-label-sm text-on-surface-variant empty:sr-only">
        {retrying ? t('actions.retrying') : ''}
      </p>
    </div>
  );
}
