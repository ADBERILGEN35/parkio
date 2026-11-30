import { Icon, cn } from '@parkio/ui';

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
 */
export function RefreshFailedNotice({
  message,
  retryLabel,
  onRetry,
  testId,
  className,
}: RefreshFailedNoticeProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={testId}
      className={cn(
        'flex flex-wrap items-center gap-sm rounded-2xl bg-surface-container px-md py-sm',
        className,
      )}
    >
      <Icon name="sync_problem" className="text-[18px] leading-none text-on-surface-variant" />
      <p className="m-0 min-w-0 flex-1 text-label-sm text-on-surface">{message}</p>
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
