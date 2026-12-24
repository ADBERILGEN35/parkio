package com.parkio.notification.infrastructure.smartreturn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import com.parkio.notification.infrastructure.delivery.SilentPeer;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.convert.ApplicationConversionService;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;

/**
 * A user-service or parking-service that accepts the connection and never answers must not hold a Smart Return job
 * without limit: each call ends at the read timeout. The clients are built the way the service builds them, from
 * their properties, over their own transport to a loopback peer.
 */
class SmartReturnClientTimeoutTest {

    private static final Duration READ_TIMEOUT = Duration.ofMillis(800);
    /** Scheduling slack for a loaded runner. An unbounded client never returns at all. */
    private static final Duration SLACK = Duration.ofSeconds(5);

    private final SilentPeer silentPeer = SilentPeer.start();

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withInitializer(context -> context.getBeanFactory()
                    .setConversionService(ApplicationConversionService.getSharedInstance()))
            .withUserConfiguration(SmartReturnUserClient.class, SmartReturnParkingClient.class)
            .withBean(RestClient.Builder.class, RestClient::builder)
            .withPropertyValues(
                    "parkio.gateway.internal-secret=synthetic-test-only",
                    "parkio.smart-return.user-service.base-url=" + silentPeer.baseUrl(),
                    "parkio.smart-return.parking-service.base-url=" + silentPeer.baseUrl(),
                    "parkio.smart-return.http.connect-timeout=300ms",
                    "parkio.smart-return.http.read-timeout=" + READ_TIMEOUT.toMillis() + "ms");

    @AfterEach
    void stopPeer() {
        silentPeer.close();
    }

    @Test
    void aUserServiceThatNeverAnswersEndsEachCallAtTheReadTimeout() {
        runner.run(context -> {
            SmartReturnUserClient users = context.getBean(SmartReturnUserClient.class);
            assertBounded(() -> users.claimDueReturnChecks(Instant.now(), 10));
            assertBounded(() -> users.claimDuePrompts(LocalDate.now(), null, 10));
            assertBounded(() -> users.completeReturnCheck(UUID.randomUUID(), Instant.now(), true, Instant.now()));
        });
    }

    @Test
    void aParkingServiceThatNeverAnswersEndsTheSearchAtTheReadTimeout() {
        runner.run(context -> {
            SmartReturnParkingClient parking = context.getBean(SmartReturnParkingClient.class);
            assertBounded(() -> parking.searchNearby(UUID.randomUUID(), 38.42, 27.14, 1000, 5));
        });
    }

    @Test
    void anUnboundedReadTimeoutIsRefusedAtStartup() {
        runner.withPropertyValues("parkio.smart-return.http.read-timeout=0s")
                .run(context -> assertThat(context).hasFailed());
        runner.withPropertyValues("parkio.smart-return.http.read-timeout=31s")
                .run(context -> assertThat(context).hasFailed());
    }

    private static void assertBounded(Runnable call) {
        long started = System.nanoTime();
        assertTimeoutPreemptively(READ_TIMEOUT.plus(SLACK),
                () -> assertThatThrownBy(call::run).isInstanceOf(ResourceAccessException.class),
                "a call to a peer that never answers must end at the read timeout");
        assertThat(Duration.ofNanos(System.nanoTime() - started)).isGreaterThanOrEqualTo(READ_TIMEOUT);
    }
}
