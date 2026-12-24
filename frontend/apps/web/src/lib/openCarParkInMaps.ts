import type { MunicipalFacility } from '@parkio/types';
import type { TFunction } from 'i18next';
import { openParkingLocationInMaps } from '@/components/parking/openParkingMaps';
import { showError } from '@/lib/toast';
import { trackNavigationStarted } from '@/services/spaTelemetry';

/** Opens the position of a car park on an outside map in a new tab, or says that it did not open. */
export function openCarParkInMaps(
  { latitude, longitude }: Pick<MunicipalFacility, 'latitude' | 'longitude'>,
  t: TFunction,
): void {
  trackNavigationStarted('MUNICIPAL_FACILITY');
  if (!openParkingLocationInMaps(latitude, longitude)) {
    showError(t('parkingSession.maps.failed', { ns: 'map' }));
  }
}
