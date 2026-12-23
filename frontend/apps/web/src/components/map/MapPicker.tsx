import { assertMapSupported } from './maplibreSetup';
import { wrapLongitude } from '@parkio/geo';
import Map, { Marker } from 'react-map-gl/maplibre';
import {
  DEFAULT_MAP_CENTER,
  DEFAULT_PICKER_ZOOM,
  LOCATED_ZOOM,
  getMapStyle,
  isValidLatLng,
} from './mapConfig';
import { Recenter } from './Recenter';
import { SpotPin } from './SpotPin';
import { useMapLibreLocale } from './useMapLibreLocale';

/** A place to show; a new `requestKey` goes there again, also after the user moved the map. */
export interface MapPickerView {
  lat: number;
  lng: number;
  requestKey: number;
  /** Known only roughly: the city view instead of the street. */
  approximate?: boolean;
}

export interface MapPickerProps {
  latitude: number | null;
  longitude: number | null;
  onPick: (lat: number, lng: number) => void;
  height?: number;
  /** Shown instead of the pin's surroundings, with or without a pin: a chosen place, the user's position. */
  view?: MapPickerView | null;
  /** Center shown before a point is picked. Defaults to the İzmir beta center. */
  fallbackCenter?: { lat: number; lng: number };
}

/** Click-to-set location picker. The chosen point is shown as a marker. */
export function MapPicker({
  latitude,
  longitude,
  onPick,
  height = 280,
  view = null,
  fallbackCenter = DEFAULT_MAP_CENTER,
}: MapPickerProps) {
  // Without the map's worker or WebGL 2 the map would stay empty: its box says that it could not load
  // and how to go on without it (D-F3a).
  assertMapSupported();
  const mapLibreLocale = useMapLibreLocale();
  const hasMarker = isValidLatLng(latitude, longitude);
  const marker = hasMarker ? { lat: latitude as number, lng: longitude as number } : null;
  const target = view ?? marker;
  const center = target ?? fallbackCenter;
  const viewZoom = view?.approximate ? DEFAULT_PICKER_ZOOM : LOCATED_ZOOM;

  return (
    <Map
      initialViewState={{ longitude: center.lng, latitude: center.lat, zoom: target ? viewZoom : DEFAULT_PICKER_ZOOM }}
      mapStyle={getMapStyle()}
      locale={mapLibreLocale}
      dragRotate={false}
      pitchWithRotate={false}
      onClick={(event) => onPick(event.lngLat.lat, wrapLongitude(event.lngLat.lng))}
      style={{ height, width: '100%', borderRadius: '0.5rem' }}
    >
      {marker ? (
        <Marker longitude={marker.lng} latitude={marker.lat} anchor="center">
          <SpotPin />
        </Marker>
      ) : null}
      {target ? (
        <Recenter
          lat={target.lat}
          lng={target.lng}
          zoom={view ? viewZoom : undefined}
          requestKey={view?.requestKey}
        />
      ) : null}
    </Map>
  );
}
