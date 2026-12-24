import type { PublicSpot } from '@parkio/types';
import { Button, Icon } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import { openParkingLocationInMaps } from '@/components/parking/openParkingMaps';
import { isListedSpot } from '@/lib/communityWarning';
import { showError } from '@/lib/toast';
import { trackNavigationStarted } from '@/services/spaTelemetry';

/**
 * The way to a spot that another driver shared, in an external map as for a car park (PG-1).
 * Nothing for a spot that has ended: there is no place left to drive to.
 */
export function SpotDirectionsButton({
  spot,
  className,
}: {
  spot: Pick<PublicSpot, 'status' | 'communityWarning' | 'latitude' | 'longitude'>;
  className?: string;
}) {
  const { t } = useTranslation('map');
  if (!isListedSpot(spot)) return null;
  return (
    <Button
      variant="secondary"
      className={className}
      aria-label={t('preview.directionsA11y')}
      onClick={() => {
        trackNavigationStarted('COMMUNITY_SPOT');
        if (!openParkingLocationInMaps(spot.latitude, spot.longitude)) showError(t('parkingSession.maps.failed'));
      }}
    >
      <Icon name="navigation" className="text-[1.125rem] leading-none" />
      {t('preview.directions')}
    </Button>
  );
}
