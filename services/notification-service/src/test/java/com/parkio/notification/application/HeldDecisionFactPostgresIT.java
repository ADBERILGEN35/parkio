package com.parkio.notification.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.notification.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.notification.application.event.PointsDeductedEvent;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * C16 (review of #987) on PostgreSQL, through the real mapping and V22: the owner's points taken back before the undo
 * of the claim are held, the undo's notice names them, and every fact held about the undo goes; the claimer's points
 * taken back are told to nobody. Events of one decision handled at the same moment wait for each other, so none of
 * them is lost.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class HeldDecisionFactPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
    }

    @Autowired private NotificationApplicationService service;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager transactions;

    @Test
    void pointsTakenBackBeforeTheUndoJoinTheOwnersNoticeAndNothingStaysHeld() {
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        ParkingSpotClaimUndoneEvent undone = new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), spot, owner, claimer,
                Instant.now().minusSeconds(120), Instant.now());

        service.handlePointsDeducted(refund(claimer, 5, undone.eventId()));
        service.handlePointsDeducted(refund(owner, 10, undone.eventId()));
        assertThat(heldFor(undone.eventId())).containsExactlyInAnyOrder(owner, claimer);
        assertThat(noticesOf(owner)).isEmpty();

        service.handleParkingSpotClaimUndone(undone);

        assertThat(noticesOf(owner)).singleElement().satisfies(metadata -> assertThat(metadata)
                .contains("\"messageKey\":\"spotClaimUndone\"", "\"points\":\"10\"", "\"parkingSpotId\":\"" + spot));
        assertThat(noticesOf(claimer)).isEmpty();
        assertThat(heldFor(undone.eventId())).isEmpty();
    }

    /**
     * Review of #987 (should-fix): the claimer's points taken back are held and committed, then the owner's are
     * handled while the undo is handled on another thread. The undo waits for the owner's commit, so its notice
     * names the owner's points and nothing stays held.
     */
    @Test
    void theOwnersPointsTakenBackWhileTheUndoIsHandledJoinTheUndosNotice() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        ParkingSpotClaimUndoneEvent undone = undo(owner, claimer);
        service.handlePointsDeducted(refund(claimer, 5, undone.eventId()));

        boolean waited = atOnce(() -> service.handlePointsDeducted(refund(owner, 10, undone.eventId())),
                () -> service.handleParkingSpotClaimUndone(undone));

        assertThat(noticesOf(owner)).singleElement().satisfies(metadata -> assertThat(metadata)
                .contains("\"messageKey\":\"spotClaimUndone\"", "\"points\":\"10\""));
        assertThat(noticesOf(claimer)).isEmpty();
        assertThat(heldFor(undone.eventId())).isEmpty();
        assertThat(waited).as("the undo waited for the owner's points to commit").isTrue();
    }

    /** The other order: the undo's notice is written, not committed, when the owner's points taken back come. */
    @Test
    void theOwnersPointsTakenBackWhileTheUndosNoticeIsWrittenJoinIt() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        ParkingSpotClaimUndoneEvent undone = undo(owner, claimer);
        service.handlePointsDeducted(refund(claimer, 5, undone.eventId()));

        boolean waited = atOnce(() -> service.handleParkingSpotClaimUndone(undone),
                () -> service.handlePointsDeducted(refund(owner, 10, undone.eventId())));

        assertThat(noticesOf(owner)).singleElement().satisfies(metadata -> assertThat(metadata)
                .contains("\"messageKey\":\"spotClaimUndone\"", "\"points\":\"10\""));
        assertThat(noticesOf(claimer)).isEmpty();
        assertThat(heldFor(undone.eventId())).isEmpty();
        assertThat(waited).as("the owner's points waited for the undo's notice to commit").isTrue();
    }

    /**
     * Review of #987: V22 is idempotent SQL. Run again on the migrated schema, it fails nothing and leaves the table
     * and its indexes as they are.
     */
    @Test
    void v22RunsAgainOnTheMigratedSchema() throws Exception {
        String v22 = new ClassPathResource("db/migration/V22__create_held_decision_facts.sql")
                .getContentAsString(StandardCharsets.UTF_8);

        jdbc.execute(v22);

        assertThat(jdbc.queryForList("SELECT indexname FROM pg_indexes WHERE tablename = 'held_decision_facts'"
                + " ORDER BY indexname", String.class)).containsExactly("idx_held_decision_facts_decision",
                "idx_held_decision_facts_held_at", "idx_held_decision_facts_user", "pk_held_decision_facts");
    }

    /**
     * Runs {@code first} in a transaction that stays open while {@code second} runs on another thread, as two
     * consumers would, then commits it and waits for {@code second}. Whether {@code second} was still waiting at the
     * commit.
     */
    private boolean atOnce(Runnable first, Runnable second) throws Exception {
        ExecutorService otherConsumer = Executors.newSingleThreadExecutor();
        AtomicBoolean waited = new AtomicBoolean();
        try {
            Future<?> concurrent = new TransactionTemplate(transactions).execute(status -> {
                first.run();
                Future<?> other = otherConsumer.submit(second);
                try {
                    other.get(1, TimeUnit.SECONDS);
                } catch (TimeoutException stillWaiting) {
                    waited.set(true);
                } catch (InterruptedException | ExecutionException failed) {
                    throw new IllegalStateException(failed);
                }
                return other;
            });
            concurrent.get(30, TimeUnit.SECONDS);
        } finally {
            otherConsumer.shutdownNow();
        }
        return waited.get();
    }

    private static ParkingSpotClaimUndoneEvent undo(UUID owner, UUID claimer) {
        return new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), UUID.randomUUID(), owner, claimer,
                Instant.now().minusSeconds(120), Instant.now());
    }

    private static PointsDeductedEvent refund(UUID user, long points, UUID undo) {
        return new PointsDeductedEvent(UUID.randomUUID(), user, points, "PARKING_CLAIMED", 100, undo, Instant.now(),
                true);
    }

    private List<UUID> heldFor(UUID decision) {
        return jdbc.queryForList("SELECT user_id FROM held_decision_facts WHERE decision_id = ?", UUID.class, decision);
    }

    private List<String> noticesOf(UUID user) {
        return jdbc.queryForList("SELECT metadata FROM notifications WHERE user_id = ?", String.class, user);
    }
}
