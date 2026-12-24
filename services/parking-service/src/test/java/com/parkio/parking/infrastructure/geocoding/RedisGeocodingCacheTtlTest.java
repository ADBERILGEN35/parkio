package com.parkio.parking.infrastructure.geocoding;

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
import java.util.UUID;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

/** How long an answer stays depends on whether it holds anything and on who may fill the cache with it (SA-2). */
class RedisGeocodingCacheTtlTest {

    @ParameterizedTest
    @CsvSource({
            "true, false, PT24H",
            "false, false, PT1H",
            "true, true, PT5M",
            "false, true, PT5M"
    })
    void keepsAnAnswer(boolean account, boolean empty, Duration kept) {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);

        new RedisGeocodingCache(redis, new ObjectMapper(), new GeocodingProperties()).put("key",
                empty ? List.of() : List.of(new GeocodeResult("1", "Çeşme, İzmir", "Çeşme", "", 38.32, 26.3)),
                account ? GeocodeCaller.signedIn(new UUID(0, 1)) : GeocodeCaller.ANONYMOUS);

        verify(values).set(eq("key"), anyString(), eq(kept));
    }
}
