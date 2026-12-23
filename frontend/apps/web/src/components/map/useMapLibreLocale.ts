import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * MapLibre's own words in the interface language: the name of the map region, the labels of its
 * attribution control and default marker, and the hint of a map that moves with two fingers.
 * MapLibre reads them when the map is created.
 */
export function useMapLibreLocale(): Record<string, string> {
  const { t } = useTranslation('map');
  return useMemo(
    () => ({
      'Map.Title': t('maplibre.mapTitle'),
      'Marker.Title': t('maplibre.markerTitle'),
      'AttributionControl.ToggleAttribution': t('maplibre.toggleAttribution'),
      'AttributionControl.MapFeedback': t('maplibre.mapFeedback'),
      'CooperativeGesturesHandler.MobileHelpText': t('maplibre.twoFingers'),
      // A laptop with a touch screen gets one of these; only a touch shows the hint on our maps.
      'CooperativeGesturesHandler.WindowsHelpText': t('maplibre.twoFingers'),
      'CooperativeGesturesHandler.MacHelpText': t('maplibre.twoFingers'),
    }),
    [t],
  );
}
