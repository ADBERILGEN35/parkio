import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * MapLibre's own words in the interface language: the name of the map region and the labels of its
 * attribution control and default marker. MapLibre reads them when the map is created.
 */
export function useMapLibreLocale(): Record<string, string> {
  const { t } = useTranslation('map');
  return useMemo(
    () => ({
      'Map.Title': t('maplibre.mapTitle'),
      'Marker.Title': t('maplibre.markerTitle'),
      'AttributionControl.ToggleAttribution': t('maplibre.toggleAttribution'),
      'AttributionControl.MapFeedback': t('maplibre.mapFeedback'),
    }),
    [t],
  );
}
