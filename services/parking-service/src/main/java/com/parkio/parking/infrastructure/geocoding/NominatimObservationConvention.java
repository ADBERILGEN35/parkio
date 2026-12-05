package com.parkio.parking.infrastructure.geocoding;

import io.micrometer.common.KeyValue;
import org.springframework.http.client.observation.ClientRequestObservationContext;
import org.springframework.http.client.observation.DefaultClientRequestObservationConvention;

/**
 * Observation convention for the Nominatim client: metrics and traces get the request path but
 * never its query (#811). The query holds the user's search text and, with a near point, the area
 * of the map they are looking at. Spring's default convention puts the whole query in the
 * {@code uri} tag of {@code http.client.requests} and in the span's {@code http.url}.
 */
final class NominatimObservationConvention extends DefaultClientRequestObservationConvention {

    @Override
    protected KeyValue uri(ClientRequestObservationContext context) {
        return withoutQuery(super.uri(context));
    }

    @Override
    protected KeyValue requestUri(ClientRequestObservationContext context) {
        return withoutQuery(super.requestUri(context));
    }

    private static KeyValue withoutQuery(KeyValue keyValue) {
        String value = keyValue.getValue();
        int query = value.indexOf('?');
        return query < 0 ? keyValue : KeyValue.of(keyValue.getKey(), value.substring(0, query));
    }
}
