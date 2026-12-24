package com.parkio.parking.presentation.dto;

import java.util.List;

/**
 * Envelope for a forward-geocoding search. Wrapping the list in an object (rather
 * than returning a bare array) keeps the response extensible (e.g. attribution or
 * provider metadata later) without breaking the client.
 *
 * <p>{@code degraded} is true when the provider was not asked or did not answer (outbound limit,
 * open circuit, timeout, provider error): {@code results} then holds only car parks that Parkio lists. When it is
 * empty, that does not mean that nothing matched, and the same search may succeed a moment later.
 */
public record GeocodeSearchResponse(List<GeocodeResultResponse> results, boolean degraded) {
}
