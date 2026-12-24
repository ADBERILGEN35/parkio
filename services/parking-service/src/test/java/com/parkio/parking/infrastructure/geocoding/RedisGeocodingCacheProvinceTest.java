package com.parkio.parking.infrastructure.geocoding;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.geocoding.GeocodeCaller;
import com.parkio.parking.application.geocoding.GeocodeResult;
import com.parkio.parking.infrastructure.config.GeocodingProperties;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

/** Cached suggestions keep their province, and those cached before it existed still read, without one. */
class RedisGeocodingCacheProvinceTest {

    @SuppressWarnings("unchecked")
    private final ValueOperations<String, String> values = mock(ValueOperations.class);
    private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
    private final RedisGeocodingCache cache;

    RedisGeocodingCacheProvinceTest() {
        when(redis.opsForValue()).thenReturn(values);
        cache = new RedisGeocodingCache(redis, new ObjectMapper(), new GeocodingProperties());
    }

    @Test
    void aCachedSuggestionKeepsItsProvince() {
        GeocodeResult result = new GeocodeResult("c1", "Çeşme, İzmir", "Çeşme", "Çeşme", 38.32, 26.30, "İzmir");
        cache.put("key", List.of(result), GeocodeCaller.SIGNED_IN);
        ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
        verify(values).set(eq("key"), json.capture(), any(Duration.class));
        when(values.get("key")).thenReturn(json.getValue());

        assertThat(cache.get("key")).contains(List.of(result));
    }

    @Test
    void aSuggestionCachedWithoutAProvinceReadsWithNone() {
        when(values.get(anyString())).thenReturn(
                "[{\"id\":\"c1\",\"displayName\":\"Çeşme\",\"primary\":\"Çeşme\",\"secondary\":\"\","
                        + "\"lat\":38.32,\"lng\":26.3}]");

        assertThat(cache.get("key")).hasValueSatisfying(results ->
                assertThat(results.get(0).province()).isNull());
    }
}
