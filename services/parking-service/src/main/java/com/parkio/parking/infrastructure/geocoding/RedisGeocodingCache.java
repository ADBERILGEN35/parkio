package com.parkio.parking.infrastructure.geocoding;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.geocoding.GeocodeCaller;
import com.parkio.parking.application.geocoding.GeocodeResult;
import com.parkio.parking.application.geocoding.GeocodingCacheUnavailableException;
import com.parkio.parking.application.port.GeocodingCache;
import com.parkio.parking.infrastructure.config.GeocodingProperties;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

/**
 * Redis-backed {@link GeocodingCache}, storing each result list as JSON.
 *
 * <p><b>Best-effort:</b> every Redis operation is guarded. An entry that cannot be understood is a miss, and a read
 * or a write that Redis does not answer is a {@link GeocodingCacheUnavailableException}, with which the search goes
 * on without the cache. So geocoding keeps working when Redis is down, just without caching, and the parking-service
 * health is never coupled to the cache.
 *
 * <p>TTL: a long one for real hits (places are stable), a short one for empty results (so a too-soon or typo'd
 * query is retried quickly rather than pinned as "nothing here" for a day), and one in between for the hits of
 * callers without an account, because anybody can fill the cache with texts of their own.
 */
@Component
public class RedisGeocodingCache implements GeocodingCache {

    private static final Logger log = LoggerFactory.getLogger(RedisGeocodingCache.class);
    private static final TypeReference<List<GeocodeResult>> LIST_TYPE = new TypeReference<>() {
    };

    private final StringRedisTemplate redis;
    private final ObjectMapper objectMapper;
    private final Duration positiveTtl;
    private final Duration negativeTtl;
    private final Duration anonymousTtl;

    public RedisGeocodingCache(StringRedisTemplate redis, ObjectMapper objectMapper,
                               GeocodingProperties properties) {
        this.redis = redis;
        this.objectMapper = objectMapper;
        this.positiveTtl = properties.getCache().getPositiveTtl();
        this.negativeTtl = properties.getCache().getNegativeTtl();
        this.anonymousTtl = properties.getCache().getAnonymousTtl();
    }

    @Override
    public Optional<List<GeocodeResult>> get(String key) {
        String json;
        try {
            json = redis.opsForValue().get(key);
        } catch (RuntimeException ex) {
            log.debug("geocoding cache read failed ({}); searching without it", ex.getClass().getSimpleName());
            throw new GeocodingCacheUnavailableException("The geocoding cache did not answer", ex);
        }
        if (json == null) {
            return Optional.empty();
        }
        try {
            return Optional.ofNullable(objectMapper.readValue(json, LIST_TYPE));
        } catch (JsonProcessingException ex) {
            log.debug("geocoding cache entry not understood ({}); treating as miss", ex.getClass().getSimpleName());
            return Optional.empty();
        }
    }

    @Override
    public void put(String key, List<GeocodeResult> results, GeocodeCaller caller) {
        String json;
        try {
            json = objectMapper.writeValueAsString(results);
        } catch (JsonProcessingException ex) {
            log.debug("geocoding answer not written as JSON ({}); not cached", ex.getClass().getSimpleName());
            return;
        }
        try {
            redis.opsForValue().set(key, json, ttl(results, caller));
        } catch (RuntimeException ex) {
            log.debug("geocoding cache write failed ({}); going on without it", ex.getClass().getSimpleName());
            throw new GeocodingCacheUnavailableException("The geocoding cache did not answer", ex);
        }
    }

    private Duration ttl(List<GeocodeResult> results, GeocodeCaller caller) {
        if (results.isEmpty()) {
            return negativeTtl;
        }
        return caller.isAnonymous() ? anonymousTtl : positiveTtl;
    }
}
