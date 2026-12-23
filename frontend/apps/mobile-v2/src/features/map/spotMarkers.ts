import type { PublicSpot } from '@parkio/types';
import { isOpenSpot, spotCommunityWarning } from '@/components/spots/statusVisuals';
import type { Translator } from '@/i18n/LocaleProvider';
import type { MapSpotMarker } from './mapHtml';

/**
 * Map pins for community spots. A spot one driver reported stays listed: its ring keeps counting
 * down, the pin carries the warning glyph and a screen reader hears the doubt.
 */
export function toMapSpotMarkers(spots: readonly PublicSpot[], t: Translator): MapSpotMarker[] {
  return spots.map((spot) => {
    const warning = spotCommunityWarning(spot);
    return {
      id: spot.id,
      lat: spot.latitude,
      lng: spot.longitude,
      createdAt: spot.createdAt,
      expiresAt: spot.expiresAt,
      live: isOpenSpot(spot),
      warning: spot.status === 'SUSPICIOUS' || warning !== null,
      // With the address, so that two pins do not have the same name.
      accessibilityLabel: [
        t('map.community.markerA11y'),
        spot.addressText?.trim(),
        warning ? t(`spot.warningShort.${warning}`) : null,
      ]
        .filter(Boolean)
        .join(', '),
    };
  });
}
