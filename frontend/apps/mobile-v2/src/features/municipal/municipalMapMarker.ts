import { isValidLatLng, type MunicipalFreshnessClock } from '@parkio/geo';
import type { MunicipalAccessClassification, MunicipalFacility } from '@parkio/types';
import type { TranslationKey } from '@/i18n/translations';
import {
  presentMunicipalFacility,
  type MunicipalFacilityPresentation,
} from '@/features/municipal/presentMunicipalFacility';
import { municipalOccupancyState, type MunicipalOccupancyState } from '@/features/municipal/occupancyState';

/**
 * Compact WebView / map marker model for municipal facilities.
 * Separate from {@link PublicSpot} / {@link MapSpotMarker} — never fused.
 * Coordinates are bridge-only; never rendered as text in RN UI.
 */
export interface MapMunicipalMarker {
  id: string;
  lat: number;
  lng: number;
  occupancyKind: MunicipalOccupancyState;
  /** Screen-reader / a11y intent string (localized by caller). */
  accessibilityLabel: string;
}

export interface MunicipalMarkerBuildOptions {
  /** Localized name used in accessibilityLabel when displayName is null. */
  unnamedLabel: string;
  /** Localized occupancy words; see `municipalOccupancyLabels`. */
  occupancyLabels: Record<MunicipalOccupancyState, string>;
  /** Localized access restrictions (#683); the label names it when the payload has one. */
  accessLabels?: Record<MunicipalAccessClassification, string>;
  /** The source line in the reader's language; see `municipalSourceText`. */
  sourceText?: (sourceLine: string | null) => string | null;
  /** Screen clock + receive time (#669): aged cached occupancy stops looking live. */
  clock?: MunicipalFreshnessClock;
}

/** Localized access restrictions for {@link MunicipalMarkerBuildOptions.accessLabels}. */
export function municipalAccessLabels(
  t: (key: TranslationKey) => string,
): Record<MunicipalAccessClassification, string> {
  return {
    PUBLIC: t('map.municipal.access.PUBLIC'),
    CUSTOMERS: t('map.municipal.access.CUSTOMERS'),
    PERMISSIVE: t('map.municipal.access.PERMISSIVE'),
    PRIVATE: t('map.municipal.access.PRIVATE'),
    RESIDENTS: t('map.municipal.access.RESIDENTS'),
    RESTRICTED: t('map.municipal.access.RESTRICTED'),
    UNKNOWN: t('map.municipal.access.UNKNOWN'),
  };
}

function buildAccessibilityLabel(
  presented: MunicipalFacilityPresentation,
  options: MunicipalMarkerBuildOptions,
): string {
  const name = presented.displayName?.trim();
  // Product a11y: "Belediye otoparkı: {name}" (unnamedLabel carries the category phrase).
  const title = name ? `${options.unnamedLabel}: ${name}` : options.unnamedLabel;
  const occupancy = options.occupancyLabels[municipalOccupancyState(presented)];
  const access =
    presented.accessClassification && options.accessLabels
      ? // A value this client does not know yet has no label (#683 review).
        (options.accessLabels[presented.accessClassification] ?? '')
      : '';
  const source = (options.sourceText ? options.sourceText(presented.sourceLine) : presented.sourceLine) ?? '';
  return [title, occupancy, access, source].filter((part) => part.length > 0).join(', ');
}

/**
 * Map a municipal facility DTO to a bridge marker, or null when coordinates are invalid.
 * Presentation values come from {@link presentMunicipalFacility} (shared geo semantics).
 */
export function toMapMunicipalMarker(
  facility: MunicipalFacility,
  options: MunicipalMarkerBuildOptions,
): MapMunicipalMarker | null {
  if (!isValidLatLng(facility.latitude, facility.longitude)) {
    return null;
  }
  const presented = presentMunicipalFacility(facility, options.clock);
  return {
    id: facility.id,
    lat: facility.latitude,
    lng: facility.longitude,
    occupancyKind: municipalOccupancyState(presented),
    accessibilityLabel: buildAccessibilityLabel(presented, options),
  };
}

/**
 * Deterministic marker list: invalid coords dropped; first occurrence of a facility id wins.
 */
export function toMapMunicipalMarkers(
  facilities: readonly MunicipalFacility[],
  options: MunicipalMarkerBuildOptions,
): MapMunicipalMarker[] {
  const seen = new Set<string>();
  const markers: MapMunicipalMarker[] = [];
  for (const facility of facilities) {
    if (seen.has(facility.id)) {
      continue;
    }
    const marker = toMapMunicipalMarker(facility, options);
    if (!marker) {
      continue;
    }
    seen.add(facility.id);
    markers.push(marker);
  }
  return markers;
}
