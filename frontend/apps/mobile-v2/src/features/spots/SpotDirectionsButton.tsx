import type { PublicSpot } from '@parkio/types';
import { Button } from '@/components/ui/Button';
import { isOpenSpot } from '@/components/spots/statusVisuals';
import { openGoogleMapsDirections } from '@/features/municipal/googleMapsDirections';
import { useT } from '@/i18n/LocaleProvider';
import { useToast } from '@/providers/ToastProvider';
import { trackNavigationStarted } from '@/services/spaTelemetry';
import type { SpotOwnership } from './useOwnSpot';

/**
 * A place to drive to: still listed, and shared by somebody else. The owner was just there, and
 * while an older server's answer leaves the owner open, nothing is offered that may go away again.
 */
export function canDriveTo(
  spot: Pick<PublicSpot, 'status' | 'communityWarning'>,
  ownership: SpotOwnership,
): boolean {
  return ownership === 'notOwn' && isOpenSpot(spot);
}

/** The way to a shared spot. Without a map app the https address opens in the browser. */
export function SpotDirectionsButton({ spot }: { spot: Pick<PublicSpot, 'latitude' | 'longitude'> }) {
  const t = useT();
  const toast = useToast();
  const open = async () => {
    trackNavigationStarted('COMMUNITY_SPOT');
    if ((await openGoogleMapsDirections(spot.latitude, spot.longitude)) !== 'opened') {
      toast.show(t('map.municipal.openInMapsFailed'), 'error');
    }
  };
  return (
    <Button
      label={t('spot.directions')}
      variant="tonal"
      size="md"
      block
      icon="directions"
      onPress={() => void open()}
      accessibilityHint={t('map.municipal.openInMapsHint')}
    />
  );
}
