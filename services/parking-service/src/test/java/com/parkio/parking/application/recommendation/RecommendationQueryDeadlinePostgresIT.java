package com.parkio.parking.application.recommendation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.MunicipalFacilityQueryService;
import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.port.FavouriteFacilityLookupPort;
import com.parkio.parking.application.recommendation.ranking.DeterministicParkingCandidateRanker;
import com.parkio.parking.application.recommendation.ranking.RankingMetrics;
import com.parkio.parking.application.recommendation.ranking.RankingProperties;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.domain.place.Destination;
import com.parkio.parking.domain.place.DestinationSource;
import com.parkio.parking.testsupport.PostgisTestImages;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import jakarta.persistence.EntityManager;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionOperations;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * The query deadline of a recommendation channel with the service's own transaction manager: PostgreSQL
 * really stops the work, for JPA queries (community spots) and JDBC queries (municipal facilities).
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class RecommendationQueryDeadlinePostgresIT {

    private static final int PERMITS = 2;

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_recommendation_deadline_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Autowired PlatformTransactionManager transactionManager;
    @Autowired EntityManager entityManager;
    @Autowired JdbcTemplate jdbc;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.lifecycle.parking-expiry.enabled", () -> "false");
        registry.add("parkio.lifecycle.moderation-timeout.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
    }

    /**
     * The second query of each transaction starts with 1.3 of the 2 s left and ends in time. For JPA those
     * 1.3 s are rounded to 1 s, so without the extra second of the transaction it was cancelled.
     */
    @Test
    void aLaterQueryThatEndsWithinTheTimeoutIsNotCancelled() {
        TransactionOperations reads =
                RecommendationApplicationService.boundedReads(transactionManager, Duration.ofSeconds(2));

        Object throughJpa = reads.execute(status -> {
            entityManager.createNativeQuery("SELECT count(*) FROM pg_sleep(0.7)").getSingleResult();
            return entityManager.createNativeQuery("SELECT count(*) FROM pg_sleep(1.2)").getSingleResult();
        });
        Long throughJdbc = reads.execute(status -> {
            jdbc.queryForObject("SELECT count(*) FROM pg_sleep(0.7)", Long.class);
            return jdbc.queryForObject("SELECT count(*) FROM pg_sleep(1.2)", Long.class);
        });

        assertThat(((Number) throughJpa).longValue()).isEqualTo(1);
        assertThat(throughJdbc).isEqualTo(1);
    }

    @Test
    void queriesPastTheDeadlineAreCancelledAndTheirConnectionsFreed() {
        ParkingApplicationService community = mock(ParkingApplicationService.class);
        MunicipalFacilityQueryService municipal = mock(MunicipalFacilityQueryService.class);
        AtomicInteger shortQueries = new AtomicInteger();
        // One long query through JPA.
        when(community.searchNearby(any())).thenAnswer(invocation -> {
            entityManager.createNativeQuery("SELECT count(*) FROM pg_sleep(20)").getSingleResult();
            return List.of();
        });
        // Many short ones through JDBC: none is long, together they are.
        when(municipal.nearby(anyDouble(), anyDouble(), anyInt(), anyInt())).thenAnswer(invocation -> {
            for (int i = 0; i < 40; i++) {
                jdbc.queryForObject("SELECT count(*) FROM pg_sleep(0.5)", Long.class);
                shortQueries.incrementAndGet();
            }
            return List.of();
        });
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        Clock clock = Clock.systemUTC();
        RankingProperties ranking = new RankingProperties();
        ranking.validate();
        ExecutorService threads = Executors.newVirtualThreadPerTaskExecutor();
        try {
            RecommendationApplicationService service = new RecommendationApplicationService(
                    community,
                    municipal,
                    mock(FavouriteFacilityLookupPort.class),
                    new DeterministicParkingCandidateRanker(clock),
                    ranking,
                    new RankingMetrics(registry),
                    null,
                    null,
                    clock,
                    new RecommendationMetrics(registry),
                    threads,
                    Duration.ofSeconds(10),
                    PERMITS,
                    RecommendationApplicationService.boundedReads(transactionManager, Duration.ofSeconds(1)));

            long started = System.nanoTime();
            assertThatThrownBy(() -> service.recommend(new RecommendationQuery(
                            UUID.randomUUID(),
                            Destination.of("Forum Bornova", 38.45, 27.2, DestinationSource.GEOCODING),
                            1500,
                            10,
                            true,
                            true)))
                    .isInstanceOf(ParkingException.class);

            // Both channels ended because their queries were cancelled, long before the 10 s budget here.
            assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofSeconds(8));
            assertThat(shortQueries.get()).isLessThan(10);
            assertThat(service.availablePermits(ParkingCandidateChannel.COMMUNITY_SPOT)).isEqualTo(PERMITS);
            assertThat(service.availablePermits(ParkingCandidateChannel.MUNICIPAL_FACILITY)).isEqualTo(PERMITS);
            assertThat(jdbc.queryForObject(
                            """
                            SELECT count(*) FROM pg_stat_activity
                             WHERE state = 'active' AND pid <> pg_backend_pid() AND query LIKE '%pg_sleep%'
                            """,
                            Long.class))
                    .isZero();
        } finally {
            threads.shutdownNow();
        }
    }
}
