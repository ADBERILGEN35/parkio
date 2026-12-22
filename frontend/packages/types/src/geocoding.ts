/**
 * Forward-geocoding (place text → coordinates) wire types — mirrors
 * parking-service's `GeocodeResultResponse` / `GeocodeSearchResponse`.
 *
 * Geocoding is proxied through the gateway (`GET /api/v1/geocoding/search`), not
 * called from the browser (ADR-014); the SPA only sees these shapes.
 */

/** A single geocoding candidate. */
export interface GeocodeResult {
  /** Stable provider id, used for list keys. */
  id: string;
  /** Full human-readable address. */
  displayName: string;
  /** Short primary label (place/street name or first address segment). */
  primary: string;
  /** Secondary label, e.g. "Konak, İzmir"; empty when unavailable. */
  secondary: string;
  /** Province (il), which `secondary` may leave out ("Derik"). Absent when the server has none. */
  province?: string | null;
  lat: number;
  lng: number;
}

/** Envelope returned by `GET /api/v1/geocoding/search`. */
export interface GeocodeSearchResponse {
  results: GeocodeResult[];
  /**
   * True when the place provider was not asked or did not answer (rate limit, open breaker,
   * timeout): `results` is then empty because the search did not run, not because nothing matches.
   * Absent from backends that predate the flag; read absent as false.
   */
  degraded?: boolean;
}
