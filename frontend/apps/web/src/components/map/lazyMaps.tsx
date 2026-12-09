import { Suspense, lazy } from 'react';
import type { MapPickerProps } from './MapPicker';
import type { SpotMapProps } from './SpotMap';

/**
 * The small maps of the spot page, the facility page and the share wizard, loaded when they are
 * shown. A static import made each of those pages wait for MapLibre (about 260 kB gzip) before
 * any of its text could render (E2E-WE-06); `MapPage` and `PublicExplorePage` already load their
 * map this way.
 */
const SpotMapModule = lazy(() => import('./SpotMap').then((module) => ({ default: module.SpotMap })));
const MapPickerModule = lazy(() =>
  import('./MapPicker').then((module) => ({ default: module.MapPicker })),
);

/** Holds the map's place while MapLibre loads, so nothing moves when it arrives. */
function MapPlaceholder({ height }: { height: number }) {
  return (
    <div
      aria-hidden="true"
      data-testid="map-placeholder"
      className="w-full animate-pulse bg-surface-container"
      style={{ height }}
    />
  );
}

export function LazySpotMap(props: SpotMapProps) {
  return (
    <Suspense fallback={<MapPlaceholder height={props.height ?? 220} />}>
      <SpotMapModule {...props} />
    </Suspense>
  );
}

export function LazyMapPicker(props: MapPickerProps) {
  return (
    <Suspense fallback={<MapPlaceholder height={props.height ?? 280} />}>
      <MapPickerModule {...props} />
    </Suspense>
  );
}
