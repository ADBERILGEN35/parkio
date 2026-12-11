package com.parkio.parking.application;

import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.MunicipalSourceFailureCategory;
import com.parkio.parking.externalsource.MunicipalSourceFailureClassifier;
import java.time.Duration;
import java.time.Instant;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.http.HttpHeaders;
import org.springframework.web.client.RestClientResponseException;

/**
 * Keeps a feed from being polled while its provider is turning Parkio away: after a 429 until its
 * {@code Retry-After} (or {@link #WITHOUT_RETRY_AFTER}), and after a connection timeout inside a window in which
 * the provider is known to refuse Parkio's address, every {@link #INSIDE_REFUSAL_WINDOW} until the window ends.
 * Kept in memory: a restart polls again at once, which costs one more refused request.
 */
final class MunicipalSyncBackoff {

    /** A 429 without a usable {@code Retry-After} pauses the feed this long. */
    static final Duration WITHOUT_RETRY_AFTER = Duration.ofMinutes(10);
    /** A longer {@code Retry-After} is cut to this, so a mistaken header cannot stop a feed for days. */
    static final Duration LONGEST_RETRY_AFTER = Duration.ofHours(1);
    /**
     * Inside a known refusal window a run is tried this often, never past the window's end, so access that
     * returns early is noticed within this time and an outage that outlasts the window still fails right after
     * it (which is what pages).
     */
    static final Duration INSIDE_REFUSAL_WINDOW = Duration.ofMinutes(15);

    private final Map<String, Pause> pauses = new ConcurrentHashMap<>();

    /** Why and until when a feed is not polled; {@code category} is the failure that started the pause. */
    record Pause(Instant until, String category) {
    }

    Optional<Pause> active(String sourceKey, Instant now) {
        Pause pause = pauses.get(sourceKey);
        return pause != null && now.isBefore(pause.until()) ? Optional.of(pause) : Optional.empty();
    }

    /** Starts a pause when this failure calls for one; any other failure leaves the next run on schedule. */
    Optional<Pause> afterFailure(String sourceKey, MunicipalParkingSourceAdapter adapter, Throwable failure,
            Instant now) {
        Optional<RestClientResponseException> tooManyRequests = tooManyRequests(failure);
        Pause pause = null;
        if (tooManyRequests.isPresent()) {
            Duration wait = retryAfter(tooManyRequests.get(), now).orElse(WITHOUT_RETRY_AFTER);
            pause = new Pause(now.plus(wait), MunicipalSourceFailureCategory.RATE_LIMITED.wireValue());
        } else if (MunicipalSourceFailureClassifier.classify(failure)
                == MunicipalSourceFailureCategory.CONNECT_TIMEOUT) {
            Optional<Instant> windowEnd = adapter.knownRefusalWindowEnd(now);
            if (windowEnd.isPresent()) {
                Instant next = now.plus(INSIDE_REFUSAL_WINDOW);
                pause = new Pause(next.isBefore(windowEnd.get()) ? next : windowEnd.get(),
                        MunicipalSourceFailureCategory.CONNECT_TIMEOUT.wireValue());
            }
        }
        if (pause == null || !now.isBefore(pause.until())) {
            pauses.remove(sourceKey);
            return Optional.empty();
        }
        pauses.put(sourceKey, pause);
        return Optional.of(pause);
    }

    private static Optional<RestClientResponseException> tooManyRequests(Throwable failure) {
        for (Throwable node = failure; node != null; node = node.getCause() == node ? null : node.getCause()) {
            if (node instanceof RestClientResponseException response && response.getStatusCode().value() == 429) {
                return Optional.of(response);
            }
        }
        return Optional.empty();
    }

    /** {@code Retry-After} as seconds or an HTTP date, between zero and {@link #LONGEST_RETRY_AFTER}. */
    static Optional<Duration> retryAfter(RestClientResponseException response, Instant now) {
        HttpHeaders headers = response.getResponseHeaders();
        String value = headers == null ? null : headers.getFirst(HttpHeaders.RETRY_AFTER);
        if (value == null || value.isBlank()) {
            return Optional.empty();
        }
        Duration wait;
        try {
            wait = Duration.ofSeconds(Long.parseLong(value.strip()));
        } catch (NumberFormatException notSeconds) {
            try {
                wait = Duration.between(now,
                        ZonedDateTime.parse(value.strip(), DateTimeFormatter.RFC_1123_DATE_TIME).toInstant());
            } catch (DateTimeParseException notADate) {
                return Optional.empty();
            }
        }
        if (wait.isNegative()) {
            return Optional.of(Duration.ZERO);
        }
        return Optional.of(wait.compareTo(LONGEST_RETRY_AFTER) > 0 ? LONGEST_RETRY_AFTER : wait);
    }
}
