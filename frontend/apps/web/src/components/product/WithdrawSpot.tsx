import { isParkioApiError } from '@parkio/api-client';
import { isPendingModeration, type PublicSpot } from '@parkio/types';
import { Button, cn } from '@parkio/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { InlineConfirmPanel } from '@/components/parking/InlineConfirmPanel';
import { focusPageContent, isFocusLost } from '@/components/routeFocus';
import { useSignedInAccount } from '@/data/hooks/useAccountMutation';
import { useWithdrawSpotMutation } from '@/data/hooks/useParkingMutations';
import { mapWithdrawalError } from '@/data/parking/errors';
import { refreshOwnSpot } from '@/data/parking/spotCache';
import { canWithdraw, isWithdrawn } from '@/data/parking/spotWithdrawal';
import { describeLocalizedApiError } from '@/i18n/map-api-error';
import '@/i18n/onDemandTexts';
import { isListedSpot } from '@/lib/communityWarning';
import { showError, showSuccess } from '@/lib/toast';
import { useOnPage } from '@/lib/useOnPage';

type FocusTarget = () => HTMLElement | null | undefined;

export interface WithdrawSpotProps {
  /** A spot that the signed-in driver shared: never pass a stranger's. */
  spot: PublicSpot;
  /** Given in a list, where the button has to name its spot. */
  address?: string;
  className?: string;
  /** Where the keyboard goes on from once the button went away with the share. */
  focusAfter: FocusTarget;
}

/** The share is not (or no longer) this account's: the page goes on without it. */
const isGone = (error: unknown) => isParkioApiError(error) && error.code === 'SPOT_NOT_FOUND';

/**
 * Takes an own share back after a question (PG-2), and says beside the button when that failed. Shows
 * nothing for a spot that is over, or while the server cannot do it yet.
 */
export function WithdrawSpot({ spot, address, className, focusAfter }: WithdrawSpotProps) {
  const { t } = useTranslation(['parking', 'common']);
  const queryClient = useQueryClient();
  const { isStillSignedIn } = useSignedInAccount();
  const onPage = useOnPage();
  const withdraw = useWithdrawSpotMutation(spot.id);
  const [asking, setAsking] = useState(false);
  // A double press must not send it twice before the pending state renders.
  const inFlight = useRef(false);
  const spotGone = useRef(false);

  useEffect(
    () => () => {
      // The page took the whole spot off the screen, and with it whatever `focusAfter` would find.
      if (spotGone.current && isFocusLost()) focusPageContent();
    },
    [],
  );

  const ask = () => {
    withdraw.reset();
    setAsking(true);
  };

  const dismiss = () => {
    if (!inFlight.current) setAsking(false);
  };

  // Goes on after the page was left: the answer is told there as well.
  const takeBack = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await withdraw.mutateAsync();
      if (isStillSignedIn()) showSuccess(t('onDemand:withdraw.success'));
    } catch (error) {
      if (!isStillSignedIn()) return;
      // A refusal means that the spot changed, and a lost answer may hide a withdrawal.
      refreshOwnSpot(queryClient, spot.id);
      spotGone.current = isGone(error);
      // Told once: beside the button, or in a toast when that is no longer on the screen.
      if (!spotGone.current && onPage.current) return;
      showError(
        isParkioApiError(error)
          ? (mapWithdrawalError(error) ?? describeLocalizedApiError(error, t).message)
          : t('onDemand:withdraw.failed'),
      );
    } finally {
      inFlight.current = false;
      setAsking(false);
    }
  };

  const offered = canWithdraw(spot);
  const { reset } = withdraw;
  useEffect(() => {
    // Refused because a driver had just taken the spot, who has given it back: the refusal is over too.
    if (offered && !inFlight.current) reset();
  }, [offered, reset]);

  const failed = withdraw.isError && !isGone(withdraw.error) && !isWithdrawn(spot);
  if (!offered && !failed) return null;

  return (
    <div className={cn('flex flex-col gap-sm', (asking || failed) && 'w-full', className)}>
      {offered ? (
        <Offer
          spot={spot}
          address={address}
          asking={asking}
          busy={withdraw.isPending}
          onAsk={ask}
          onDismiss={dismiss}
          onConfirm={() => void takeBack()}
          focusAfter={focusAfter}
        />
      ) : null}
      {failed ? (
        <FriendlyApiErrorMessage
          error={withdraw.error}
          mapper={mapWithdrawalError}
          fallback={t('onDemand:withdraw.failed')}
        />
      ) : null}
    </div>
  );
}

/** What taking it back does, by whether the map shows the spot now. */
function effectKey(spot: PublicSpot): string {
  if (isPendingModeration(spot.status)) return 'onDemand:withdraw.waiting';
  return isListedSpot(spot) ? 'onDemand:withdraw.live' : 'onDemand:withdraw.unlisted';
}

function Offer({
  spot,
  address,
  asking,
  busy,
  onAsk,
  onDismiss,
  onConfirm,
  focusAfter,
}: {
  spot: PublicSpot;
  address: string | undefined;
  asking: boolean;
  busy: boolean;
  onAsk: () => void;
  onDismiss: () => void;
  onConfirm: () => void;
  focusAfter: FocusTarget;
}) {
  const { t } = useTranslation(['parking', 'common']);
  const effectId = useId();
  const regionRef = useRef<HTMLDivElement>(null);
  const askRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const focusAfterRef = useRef(focusAfter);

  useLayoutEffect(() => {
    focusAfterRef.current = focusAfter;
  });

  useLayoutEffect(() => {
    const region = regionRef.current;
    return () => {
      // Runs while the button is still on the page: whoever stands on it is taken along before it goes.
      if (region?.contains(document.activeElement)) focusAfterRef.current()?.focus();
    };
  }, []);

  return (
    <div ref={regionRef}>
      {asking ? (
        <InlineConfirmPanel
          className="flex max-w-xl flex-col gap-sm rounded-2xl bg-surface-container-low p-md"
          testId="withdraw-spot-confirm"
          title={t('onDemand:withdraw.title')}
          describedBy={effectId}
          onDismiss={onDismiss}
          initialFocusRef={keepRef}
          returnFocusRef={askRef}
        >
          <div id={effectId} className="flex flex-col gap-xs text-body-md text-on-surface-variant">
            <p className="m-0">{t(effectKey(spot))}</p>
            <p className="m-0">{t('onDemand:withdraw.effect')}</p>
          </div>
          <div className="flex flex-wrap gap-sm">
            <Button
              variant="destructive"
              className="min-w-0 flex-1 tight:basis-full aria-disabled:opacity-60"
              onClick={onConfirm}
              aria-disabled={busy}
              aria-busy={busy}
              data-testid="withdraw-spot-yes"
            >
              {t(busy ? 'onDemand:withdraw.busy' : 'onDemand:withdraw.confirm')}
            </Button>
            <Button
              ref={keepRef}
              variant="ghost"
              className="min-w-0 flex-1 tight:basis-full aria-disabled:opacity-60"
              onClick={onDismiss}
              aria-disabled={busy}
            >
              {t('common:actions.cancel')}
            </Button>
          </div>
        </InlineConfirmPanel>
      ) : (
        <Button
          ref={askRef}
          variant="outline"
          className={address === undefined ? 'w-full' : undefined}
          onClick={onAsk}
          aria-label={address === undefined ? undefined : t('onDemand:withdraw.ctaFor', { address })}
          data-testid="withdraw-spot"
        >
          {t('onDemand:withdraw.cta')}
        </Button>
      )}
    </div>
  );
}
