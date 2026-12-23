import { assertMapSupported } from './maplibreSetup';
import { Icon, cn } from '@parkio/ui';
import { useState } from 'react';
import Map, { Marker } from 'react-map-gl/maplibre';
import { DETAIL_ZOOM, getMapStyle } from './mapConfig';
import { SpotPin } from './SpotPin';
import { useMapLibreLocale } from './useMapLibreLocale';

export interface SpotMapProps {
  latitude: number;
  longitude: number;
  height?: number;
  /** Accessible name for the map region (and marker when custom). */
  ariaLabel?: string;
  /**
   * Marker presentation. `municipal` reuses inventory visual language (garage pin)
   * without forking the map stack; default is the pin of a community spot.
   */
  markerPresentation?: 'default' | 'municipal';
  /** One finger scrolls the page the map stands on; the map moves with two. */
  cooperativeGestures?: boolean;
}

/**
 * Read-only map centered on a single spot, with one marker. A style that cannot be loaded ends in the
 * map's own "could not load" box (`lazyMaps`), which offers a retry.
 */
export function SpotMap({
  latitude,
  longitude,
  height = 220,
  ariaLabel,
  markerPresentation = 'default',
  cooperativeGestures = false,
}: SpotMapProps) {
  // Without the map's worker or WebGL 2 the map would stay empty: its box says that it could not load
  // (D-F3a).
  assertMapSupported();
  const mapLibreLocale = useMapLibreLocale();
  const [styleReady, setStyleReady] = useState(false);
  const [styleError, setStyleError] = useState<Error | null>(null);
  // Thrown while rendering, where the box's boundary catches it: without its style the map stays empty.
  if (styleError) throw styleError;
  return (
    <div
      role="region"
      aria-label={ariaLabel}
      data-testid="spot-map"
      style={{ height, width: '100%' }}
    >
      <Map
        initialViewState={{ longitude, latitude, zoom: DETAIL_ZOOM }}
        mapStyle={getMapStyle()}
        locale={mapLibreLocale}
        scrollZoom={false}
        cooperativeGestures={cooperativeGestures}
        dragRotate={false}
        pitchWithRotate={false}
        style={{ height: '100%', width: '100%', borderRadius: '0.5rem' }}
        onStyleData={() => setStyleReady(true)}
        onError={(event) => {
          // A tile or source that fails names itself; the rest of the map still shows.
          if (!styleReady && !('sourceId' in event) && !('tile' in event)) {
            setStyleError(event.error instanceof Error ? event.error : new Error('The map style failed to load'));
          }
        }}
      >
        {markerPresentation === 'municipal' ? (
          <Marker longitude={longitude} latitude={latitude} anchor="bottom">
            <div
              role="img"
              aria-label={ariaLabel}
              data-testid="spot-map-municipal-marker"
              className={cn(
                'pointer-events-none flex h-10 w-10 items-center justify-center',
                'rounded-xl border-2 border-white bg-surface-container-lowest shadow-lg',
              )}
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-secondary text-on-secondary shadow-sm">
                <Icon name="local_parking" className="text-[0.875rem] leading-none" filled />
              </span>
            </div>
          </Marker>
        ) : (
          <Marker longitude={longitude} latitude={latitude} anchor="center">
            <SpotPin />
          </Marker>
        )}
      </Map>
    </div>
  );
}
