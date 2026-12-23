import { Icon, cn } from '@parkio/ui';
import { useEffect, useState } from 'react';

export interface RefreshFailedNoticeProps {
  message: string;
  retryLabel: string;
  onRetry: () => void;
  testId: string;
  className?: string;
}

/**
 * Non-blocking notice for a failed background refetch (#669). The cached results stay
 * on screen; the user learns they may be out of date and can retry.
 *
 * The live region mounts empty and gets its sentence after the first render: a region that
 * arrives already holding its text is not read by some screen readers.
 */
export function RefreshFailedNotice({
  message,
  retryLabel,
  onRetry,
  testId,
  className,
}: RefreshFailedNoticeProps) {
  const [spoken, setSpoken] = useState('');
  useEffect(() => setSpoken(message), [message]);
  return (
    <div
      data-testid={testId}
      className={cn(
        'flex flex-wrap items-center gap-sm rounded-2xl bg-surface-container px-md py-sm',
        className,
      )}
    >
      <Icon name="sync_problem" className="text-[1.125rem] leading-none text-on-surface-variant" />
      <p
        role="status"
        aria-live="polite"
        className="m-0 min-w-0 flex-1 text-label-sm text-on-surface"
      >
        {spoken}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 rounded-full bg-primary px-md py-xs text-label-sm font-semibold text-on-primary hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        {retryLabel}
      </button>
    </div>
  );
}
