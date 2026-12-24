package com.parkio.parking.infrastructure.geocoding;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.geocoding.GeocodingCacheUnavailableException;
import com.parkio.parking.infrastructure.config.GeocodingProperties;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

class RedisGeocodingCacheReadTest {

    private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
    @SuppressWarnings("unchecked")
    private final ValueOperations<String, String> values = mock(ValueOperations.class);
    private final RedisGeocodingCache cache =
            new RedisGeocodingCache(redis, new ObjectMapper(), new GeocodingProperties());

    @BeforeEach
    void values() {
        when(redis.opsForValue()).thenReturn(values);
    }

    /** The search has to know that it waited for nothing. */
    @Test
    void aReadThatRedisDoesNotAnswerIsNoMiss() {
        when(values.get("key")).thenThrow(new QueryTimeoutException("Redis command timed out"));

        assertThatThrownBy(() -> cache.get("key")).isInstanceOf(GeocodingCacheUnavailableException.class);
    }

    /** Redis did answer, so the new answer of the provider can replace the entry. */
    @Test
    void anEntryThatCannotBeUnderstoodIsAMiss() {
        when(values.get("key")).thenReturn("[{\"id\":", "null", null);

        assertThat(cache.get("key")).isEmpty();
        assertThat(cache.get("key")).isEmpty();
        assertThat(cache.get("key")).isEmpty();
    }
}
