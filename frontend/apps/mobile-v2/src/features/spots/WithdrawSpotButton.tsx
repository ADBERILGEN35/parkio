import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ParkingStatus, PublicSpot, Spot } from '@parkio/types';
import { Button } from '@/components/ui/Button';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { spotTitle } from '@/components/spots/spotChips';
import { parkingKeys } from '@/data/keys';
import { useSessionMutation } from '@/data/useSessionMutation';
import { useT } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { describeApiError } from '@/lib/apiErrors';
import { useToast } from '@/providers/ToastProvider';
import { parkingApi } from '@/services/api';

const WAITING: readonly ParkingStatus[] = ['PENDING_VALIDATION', 'PENDING_REVIEW'];
const LISTED: readonly ParkingStatus[] = ['ACTIVE', 'VERIFIED', 'SUSPICIOUS'];

/**
 * Whether the owner can still take the spot back. A server that cannot do it yet does not send
 * `endReason` either, which a newer one always sends: then nothing is offered.
 */
export function canWithdraw(spot: Pick<PublicSpot, 'status' | 'endReason'>): boolean {
  return spot.endReason !== undefined && (WAITING.includes(spot.status) || LISTED.includes(spot.status));
}

/** What the withdrawal changes, by where the spot stands. */
function effectKey({ status, communityWarning }: PublicSpot): TranslationKey {
  if (WAITING.includes(status)) return 'spot.withdraw.confirmBodyPending';
  // The server warns about a suspicious spot for as long as it is on the map; without a warning reports took it off.
  if (status === 'SUSPICIOUS' && communityWarning === null) return 'spot.withdraw.confirmBodyUnlisted';
  return 'spot.withdraw.confirmBody';
}

/** Takes one of the caller's own spots back, after a question (PG-2). */
export function WithdrawSpotButton({ spot, inList }: { spot: PublicSpot; inList?: boolean }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const withdraw = useSessionMutation({
    mutationFn: () => parkingApi.withdrawSpot(spot.id),
    onSuccess: (withdrawn) => {
      // Shown at once, not only after the next read.
      queryClient.setQueryData<Spot[]>(parkingKeys.mySpots(), (own) =>
        own?.map((item) => (item.id === withdrawn.id ? withdrawn : item)),
      );
      queryClient.setQueryData<PublicSpot>(parkingKeys.spot(spot.id), withdrawn);
      toast.show(t('spot.withdraw.success'), 'success');
    },
    onError: (error) => toast.show(describeApiError(error, t).message, 'error'),
    onSettled: () => {
      setAsking(false);
      // A refusal means that the spot changed, and a lost answer may hide a withdrawal.
      void queryClient.invalidateQueries({ queryKey: parkingKeys.mySpots() });
      void queryClient.invalidateQueries({ queryKey: parkingKeys.spot(spot.id) });
      void queryClient.invalidateQueries({ queryKey: parkingKeys.nearbyRoot() });
    },
  });
  return (
    <>
      <Button
        label={t('spot.withdraw')}
        // Every row of the list has this button, so it names its place.
        accessibilityLabel={inList ? `${t('spot.withdraw')}, ${spotTitle(spot, t)}` : undefined}
        icon="undo-variant"
        variant={inList ? 'ghost' : 'tonal'}
        size="md"
        block={!inList}
        wrapLabel
        onPress={() => setAsking(true)}
      />
      <ConfirmModal
        visible={asking}
        title={t('spot.withdraw.confirmTitle')}
        body={`${t(effectKey(spot))} ${t('spot.withdraw.confirmEffect')}`}
        confirmLabel={t('spot.withdraw.confirmCta')}
        cancelLabel={t('common.cancel')}
        confirmVariant="destructive"
        loading={withdraw.isPending}
        onConfirm={() => withdraw.mutate()}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}
