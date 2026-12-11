package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.application.port.OsmImportSupportRepository;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.MunicipalSyncResult;
import com.parkio.parking.externalsource.MunicipalSyncRunStatus;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.ResourceAccessException;

/** A provider that turns Parkio away is not polled again until it said, or until its refusal window ends. */
class MunicipalFacilitySyncServiceBackoffTest {
    private static final String KEY = "istanbul-ispark-parks";
    private static final UUID SOURCE_ID = UUID.fromString("77777777-7777-7777-7777-777777777777");

    private final MutableClock clock = new MutableClock(Instant.parse("2026-12-11T12:00:00Z"));
    private final MunicipalParkingSourceAdapter adapter = mock(MunicipalParkingSourceAdapter.class);
    private final MunicipalSourceSyncRunRepository runs = mock(MunicipalSourceSyncRunRepository.class);
    private MunicipalFacilitySyncService service;

    @BeforeEach
    void setUp() {
        when(adapter.sourceKey()).thenReturn(KEY);
        when(adapter.knownRefusalWindowEnd(any())).thenReturn(Optional.empty());
        MunicipalDataSourceRepository sources = mock(MunicipalDataSourceRepository.class);
        when(sources.requireBySourceKey(KEY)).thenReturn(new MunicipalDataSourceRepository.Source(
                SOURCE_ID, KEY, "publisher", "attribution", 300, 900, null, true));
        when(runs.tryStart(eq(SOURCE_ID), any(), any())).thenAnswer(inv -> Optional.of(UUID.randomUUID()));
        when(runs.complete(any(), any(), any(), any(), any())).thenReturn(true);
        service = new MunicipalFacilitySyncService(List.of(adapter), sources, runs,
                mock(MunicipalFacilityIngestWriter.class), mock(OsmImportSupportRepository.class), clock);
    }

    @Test
    void aTooManyRequestsAnswerPausesTheFeedForItsRetryAfter() {
        HttpHeaders headers = new HttpHeaders();
        headers.set(HttpHeaders.RETRY_AFTER, "300");
        when(adapter.fetch()).thenThrow(tooManyRequests(headers));

        assertThat(service.sync(KEY).errorCategory()).isEqualTo("rate_limited");
        clock.advance(Duration.ofMinutes(2));
        MunicipalSyncResult paused = service.sync(KEY);
        clock.advance(Duration.ofMinutes(3));
        service.sync(KEY);

        assertThat(paused.status()).isEqualTo(MunicipalSyncRunStatus.SKIPPED);
        assertThat(paused.errorCategory()).isEqualTo("rate_limited");
        verify(adapter, times(2)).fetch();
        verify(runs, times(2)).tryStart(eq(SOURCE_ID), any(), any());
    }

    @Test
    void aTooManyRequestsAnswerWithoutRetryAfterPausesTheFeedTenMinutes() {
        when(adapter.fetch()).thenThrow(tooManyRequests(new HttpHeaders()));

        service.sync(KEY);
        clock.advance(Duration.ofMinutes(9));
        assertThat(service.sync(KEY).status()).isEqualTo(MunicipalSyncRunStatus.SKIPPED);
        clock.advance(Duration.ofMinutes(1));
        service.sync(KEY);

        verify(adapter, times(2)).fetch();
    }

    @Test
    void aRetryAfterOfDaysIsCutToAnHour() {
        HttpHeaders headers = new HttpHeaders();
        headers.set(HttpHeaders.RETRY_AFTER, "604800");
        when(adapter.fetch()).thenThrow(tooManyRequests(headers));

        service.sync(KEY);
        clock.advance(Duration.ofMinutes(59));
        assertThat(service.sync(KEY).status()).isEqualTo(MunicipalSyncRunStatus.SKIPPED);
        clock.advance(Duration.ofMinutes(1));
        service.sync(KEY);

        verify(adapter, times(2)).fetch();
    }

    @Test
    void aConnectTimeoutInsideARefusalWindowIsRetriedEveryFifteenMinutesAndRightWhenTheWindowEnds() {
        clock.set(Instant.parse("2026-12-11T16:40:00Z"));
        when(adapter.knownRefusalWindowEnd(any())).thenAnswer(inv -> {
            Instant now = inv.getArgument(0);
            Instant end = Instant.parse("2026-12-11T17:00:00Z");
            return now.isBefore(end) ? Optional.of(end) : Optional.empty();
        });
        when(adapter.fetch()).thenThrow(connectTimeout());

        assertThat(service.sync(KEY).errorCategory()).isEqualTo("connect_timeout");
        clock.advance(Duration.ofMinutes(2));
        assertThat(service.sync(KEY).status()).isEqualTo(MunicipalSyncRunStatus.SKIPPED);
        clock.set(Instant.parse("2026-12-11T16:55:00Z"));
        service.sync(KEY);
        clock.set(Instant.parse("2026-12-11T16:58:00Z"));
        assertThat(service.sync(KEY).status()).isEqualTo(MunicipalSyncRunStatus.SKIPPED);
        clock.set(Instant.parse("2026-12-11T17:00:00Z"));
        service.sync(KEY);
        clock.set(Instant.parse("2026-12-11T17:02:00Z"));
        service.sync(KEY);

        // 16:40, 16:55 and 17:00 inside the window, then every scheduled run after it.
        verify(adapter, times(4)).fetch();
    }

    @Test
    void aConnectTimeoutOutsideARefusalWindowKeepsTheSchedule() {
        when(adapter.fetch()).thenThrow(connectTimeout());

        service.sync(KEY);
        clock.advance(Duration.ofMinutes(2));
        assertThat(service.sync(KEY).status()).isEqualTo(MunicipalSyncRunStatus.FAILED);

        verify(adapter, times(2)).fetch();
    }

    private static HttpClientErrorException tooManyRequests(HttpHeaders headers) {
        return HttpClientErrorException.create(HttpStatus.TOO_MANY_REQUESTS, "Too Many Requests", headers,
                new byte[0], StandardCharsets.UTF_8);
    }

    private static ResourceAccessException connectTimeout() {
        return new ResourceAccessException("I/O error", new SocketTimeoutException("Connect timed out"));
    }

    private static final class MutableClock extends Clock {
        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration duration) {
            now = now.plus(duration);
        }

        void set(Instant instant) {
            now = instant;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
