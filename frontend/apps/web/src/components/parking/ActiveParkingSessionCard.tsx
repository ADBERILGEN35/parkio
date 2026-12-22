import { Button, Icon, SkeletonBlock, cn } from '@parkio/ui';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ActiveParkingSessionDetailsProps } from './ActiveParkingSessionDetails';
import { useParkingParts } from './parkingParts';

/** The running parking record on the map. Its file loads once there is a record to show. */
export function ActiveParkingSessionCard(props: ActiveParkingSessionDetailsProps) {
  const { t } = useTranslation('common');
  const { parts, failed, retry } = useParkingParts();
  const [retried, setRetried] = useState(false);
  const place = useRef<HTMLDivElement>(null);
  return (
    <div ref={place} tabIndex={-1} className="outline-none">
      {parts ? (
        <parts.ActiveParkingSessionDetails {...props} />
      ) : failed ? (
        <ActiveParkingSessionErrorCard
          onRetry={() => {
            // The pressed button goes away: the keyboard stays with the card, not at the page's start.
            place.current?.focus();
            setRetried(true);
            retry();
          }}
        />
      ) : (
        // On screen only in place of the error: most often the file is there within a moment, and the
        // card fades in as it does after the record itself has been read.
        <div
          role="status"
          aria-label={t('actions.loading')}
          className={retried ? 'pointer-events-auto rounded-3xl glass-panel p-md shadow-deep' : 'sr-only'}
        >
          <SkeletonBlock className="h-64 w-full" rounded="2xl" />
        </div>
      )}
    </div>
  );
}

/** Compact recoverable error strip — no toast loops. */
export function ActiveParkingSessionErrorCard({
  onRetry,
  className,
}: {
  onRetry: () => void;
  className?: string;
}) {
  const { t } = useTranslation(['map', 'common']);

  return (
    <div
      role="alert"
      data-testid="active-parking-session-error"
      className={cn(
        'pointer-events-auto animate-fade-in-up rounded-3xl glass-panel p-md shadow-deep',
        className,
      )}
    >
      <div className="flex items-center gap-md">
        <span
          aria-hidden
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-surface-container text-on-surface-variant"
        >
          <Icon name="directions_car" className="text-[22px] leading-none" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-body-md font-semibold text-on-surface">{t('parkingSession.error')}</p>
        </div>
        <Button type="button" variant="secondary" onClick={onRetry} className="shrink-0">
          {t('actions.retry', { ns: 'common' })}
        </Button>
      </div>
    </div>
  );
}