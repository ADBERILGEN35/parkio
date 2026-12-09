package com.parkio.parking.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Connection;
import java.sql.Statement;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/** The relay bean as the application runs it, against PostgreSQL, while another session holds a lock. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class ParkingOutboxRelayLockWaitPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_parking_relay_lock_it")
            .withUsername("parkio")
            .withPassword("parkio")
            .withStartupTimeout(Duration.ofMinutes(3));

    @DynamicPropertySource
    static void configure(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGIS::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGIS::getUsername);
        registry.add("spring.datasource.password", POSTGIS::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGIS::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.kafka.relay.enabled", () -> "true");
        registry.add("parkio.kafka.relay.transaction-timeout-seconds", () -> "1");
    }

    @Autowired
    private ParkingOutboxRelay relay;

    @Autowired
    private DataSource dataSource;

    @Test
    void aTickThatWaitsForALockGivesUpWhenItsTimeIsOver() throws Exception {
        try (Connection otherSession = dataSource.getConnection(); Statement lock = otherSession.createStatement()) {
            otherSession.setAutoCommit(false);
            lock.execute("LOCK TABLE outbox_events IN ACCESS EXCLUSIVE MODE");

            CompletableFuture<Void> tick = CompletableFuture.runAsync(relay::publishPending);

            assertThatThrownBy(() -> tick.get(20, TimeUnit.SECONDS)).isInstanceOf(ExecutionException.class);
            otherSession.rollback();
        }
    }
}
