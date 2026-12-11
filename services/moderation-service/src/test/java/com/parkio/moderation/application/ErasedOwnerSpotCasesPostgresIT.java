package com.parkio.moderation.application;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.moderation.application.command.CreateReportCommand;
import com.parkio.moderation.application.command.DecideSpotReviewCommand;
import com.parkio.moderation.application.command.ResolveCaseCommand;
import com.parkio.moderation.application.event.AiValidationCompletedEvent;
import com.parkio.moderation.application.event.ParkingSpotCreatedEvent;
import com.parkio.moderation.application.event.ParkingSpotReviewFailedEvent;
import com.parkio.moderation.application.event.UserErasureRequestedEvent;
import com.parkio.moderation.application.event.UserErasureRestoreReplayRequestedEvent;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;
import javax.sql.DataSource;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * #841 on the real schema (Flyway, Hibernate validate), with synthetic data only. parking-service
 * ends an erased owner's open spots and publishes nothing (#816), so moderation-service's own
 * erasure closes the open cases on the owner's spots, and the photo cases linked to those spots, as
 * {@code EXPIRED} with reason {@code OWNER_ERASED}, records the spots as ones that take no decision,
 * and refuses a late decision with 409 {@code CASE_EXPIRED}. The owner's spots are those
 * {@code ParkingSpotCreated} named (V20 {@code spot_owners}) and those of the owner's own cases, so
 * the cases an AI result or a report opened, which carry no owner id, are reached too. Nothing it
 * writes carries the time of the erasure. V19 closes the cases an erasure left open before this fix.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class ErasedOwnerSpotCasesPostgresIT {

    private static final UUID SENTINEL = AccountErasureHandler.ERASED_USER_SENTINEL;
    private static final String V19 = "db/migration/V19__close_open_spot_cases_of_erased_owners.sql";
    private static final String OWNER_ERASED = "OWNER_ERASED";
    /** A case's own times, long before any erasure in these tests, with microseconds as PostgreSQL keeps them. */
    private static final Instant OPENED = Instant.parse("2026-03-02T08:15:30.123456Z");
    private static final Instant UPDATED = Instant.parse("2026-03-04T17:40:05.654321Z");
    /** When the spots ParkingSpotCreated announces in these tests were created, before their cases opened. */
    private static final Instant CREATED = Instant.parse("2026-03-01T07:45:10.111111Z");
    /**
     * When parking-service's status history says an erased owner's spot ended (its OWNER_ERASED row,
     * one microsecond after the spot's last update): the time its one-off re-emission sends (#841).
     */
    private static final Instant SPOT_ENDED = Instant.parse("2026-03-05T11:20:00.000001Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_moderation_erased_owner_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.kafka.listener.auto-startup", () -> "false");
        registry.add("parkio.gateway.internal-secret",
                () -> "test-only-parkio-gateway-internal-secret-0123456789");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private AccountErasureHandler erasure;

    @Autowired
    private ModerationApplicationService service;

    @Autowired
    private ParkingSpotCreatedHandler spotCreated;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private DataSource dataSource;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Test
    void erasingAnOwnerClosesTheirOpenAndInReviewSpotCasesWithTheCasesOwnTimes() {
        UUID owner = UUID.randomUUID();
        UUID openSpot = UUID.randomUUID();
        UUID inReviewSpot = UUID.randomUUID();
        UUID decidedSpot = UUID.randomUUID();
        UUID bystanderSpot = UUID.randomUUID();
        UUID open = insertSpotCase(openSpot, owner, "OPEN", OPENED, OPENED);
        UUID inReview = insertSpotCase(inReviewSpot, owner, "IN_REVIEW", OPENED, UPDATED);
        UUID decided = insertDecidedSpotCase(decidedSpot, owner);
        UUID bystander = insertSpotCase(bystanderSpot, UUID.randomUUID(), "OPEN", OPENED, OPENED);
        Map<String, Long> outboxBefore = outboxTypes();
        long decisionsBefore = count("SELECT count(*) FROM moderation_decisions");

        erasure.handle(request(owner));

        assertOwnersCaseExpiredWithItsOwnTimes(open, OWNER_ERASED, OPENED);
        assertOwnersCaseExpiredWithItsOwnTimes(inReview, OWNER_ERASED, UPDATED);
        assertThat(caseRow(open).owner()).isEqualTo(SENTINEL);
        assertThat(caseRow(inReview).owner()).isEqualTo(SENTINEL);
        assertThat(failure(openSpot)).isEqualTo(OWNER_ERASED + " failed=" + OPENED + " recorded=" + OPENED);
        assertThat(failure(inReviewSpot)).isEqualTo(OWNER_ERASED + " failed=" + UPDATED + " recorded=" + UPDATED);
        assertThat(lockCreatedAt(openSpot)).isEqualTo(OPENED);
        assertThat(lockCreatedAt(inReviewSpot)).isEqualTo(OPENED);

        CaseRow decidedAfter = caseRow(decided);
        assertThat(decidedAfter.status()).isEqualTo("RESOLVED");
        assertThat(decidedAfter.resolvedAt()).isEqualTo(UPDATED);
        // Only its owner id moved to the sentinel, with one new version.
        assertThat(decidedAfter.owner()).isEqualTo(SENTINEL);
        assertThat(decidedAfter.version()).isEqualTo(1L);
        assertThat(failure(decidedSpot)).isNull();
        assertThat(caseRow(bystander).status()).isEqualTo("OPEN");
        assertThat(failure(bystanderSpot)).isNull();

        // Nobody decided: no decision is recorded and nothing but the erasure ACK is published.
        assertThat(count("SELECT count(*) FROM moderation_decisions")).isEqualTo(decisionsBefore);
        Map<String, Long> added = added(outboxBefore, outboxTypes());
        assertThat(added).containsExactly(Map.entry("UserErasureAcknowledged", 1L));
    }

    /**
     * The usual case of a spot in review: the AI result opened it, and an AI result knows no owner,
     * so the case carries no owner id. moderation-service learned the spot's owner from
     * ParkingSpotCreated, so the owner's erasure finds the spot, closes the case at its own last
     * change and records the spot as ended. So does a case a report opened on the owner's published
     * spot. The owner's spot without a case is recorded as ended too, at its creation, so a late AI
     * result opens no case for it and a decision from the queue is refused. No case gets the owner id
     * (it would reach gamification as a penalty target), and the owner's spot_owners rows are deleted.
     */
    @Test
    void erasureClosesTheCasesAnAiResultAndAReportOpenedOnTheOwnersSpots() {
        UUID owner = UUID.randomUUID();
        UUID inReviewSpot = UUID.randomUUID();
        UUID publishedSpot = UUID.randomUUID();
        UUID quietSpot = UUID.randomUUID();
        UUID othersSpot = UUID.randomUUID();
        spotCreated.handle(created(inReviewSpot, owner));
        spotCreated.handle(created(publishedSpot, owner));
        spotCreated.handle(created(quietSpot, owner));
        spotCreated.handle(created(othersSpot, UUID.randomUUID()));
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), inReviewSpot));
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), othersSpot));
        service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT,
                publishedSpot, ModerationReason.PRIVATE_PROPERTY, "blocks a driveway"));
        UUID aiCase = openCaseOn(inReviewSpot);
        UUID reportCase = openCaseOn(publishedSpot);
        UUID othersCase = openCaseOn(othersSpot);
        CaseRow aiBefore = caseRow(aiCase);
        CaseRow reportBefore = caseRow(reportCase);
        assertThat(aiBefore.owner()).isNull();
        assertThat(reportBefore.owner()).isNull();
        Map<String, Long> outboxBefore = outboxTypes();

        erasure.handle(request(owner));

        assertClosedWithoutDecision(aiCase, OWNER_ERASED, aiBefore);
        assertClosedWithoutDecision(reportCase, OWNER_ERASED, reportBefore);
        assertThat(caseRow(aiCase).owner()).isNull();
        assertThat(caseRow(reportCase).owner()).isNull();
        assertThat(failure(inReviewSpot)).isEqualTo(ended(lastChange(aiBefore)));
        assertThat(failure(publishedSpot)).isEqualTo(ended(lastChange(reportBefore)));
        assertThat(failure(quietSpot)).isEqualTo(ended(CREATED));
        assertThat(lockCreatedAt(quietSpot)).isEqualTo(CREATED);
        assertThat(caseRow(othersCase).status()).isEqualTo("OPEN");
        assertThat(failure(othersSpot)).isNull();
        assertThat(spotOwner(inReviewSpot)).isNull();
        assertThat(spotOwner(publishedSpot)).isNull();
        assertThat(spotOwner(quietSpot)).isNull();
        assertThat(spotOwner(othersSpot)).isNotNull();
        assertThat(count("SELECT count(*) FROM spot_owners WHERE owner_user_id = ?", owner)).isZero();
        assertThat(added(outboxBefore, outboxTypes())).containsExactly(Map.entry("UserErasureAcknowledged", 1L));

        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), quietSpot));
        assertThat(openCasesOn(quietSpot)).isZero();
        assertThatThrownBy(() -> service.decideSpotReview(
                new DecideSpotReviewCommand(quietSpot, UUID.randomUUID(), ModerationAction.APPROVE, "late")))
                .isInstanceOf(ModerationException.class)
                .extracting(ex -> ((ModerationException) ex).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
    }

    /**
     * Events are not ordered across topics: the owner's erasure ran before the spot's
     * ParkingSpotCreated reached moderation-service, and the spot's AI result came in between and
     * opened a case. parking-service ended the spot in its own erasure, so the late event closes the
     * spot's moderation as the erasure would have: the case at its own last change, the spot recorded
     * as ended at the latest time moderation had for it (its creation, or its open case's last
     * change), never the clock, and no row keeps the owner's id.
     */
    @Test
    void aParkingSpotCreatedArrivingAfterItsOwnersErasureClosesTheSpot() {
        UUID owner = UUID.randomUUID();
        UUID spotWithCase = UUID.randomUUID();
        UUID quietSpot = UUID.randomUUID();
        erasure.handle(request(owner));
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), spotWithCase));
        UUID aiCase = openCaseOn(spotWithCase);
        CaseRow before = caseRow(aiCase);
        Map<String, Long> outboxBefore = outboxTypes();
        long decisionsBefore = count("SELECT count(*) FROM moderation_decisions");

        spotCreated.handle(created(spotWithCase, owner));
        spotCreated.handle(created(quietSpot, owner));

        assertClosedWithoutDecision(aiCase, OWNER_ERASED, before);
        assertThat(caseRow(aiCase).owner()).isNull();
        assertThat(failure(spotWithCase)).isEqualTo(ended(lastChange(before)));
        assertThat(failure(quietSpot)).isEqualTo(ended(CREATED));
        assertThat(lockCreatedAt(quietSpot)).isEqualTo(CREATED);
        assertThat(spotOwner(spotWithCase)).isNull();
        assertThat(spotOwner(quietSpot)).isNull();
        assertThat(count("SELECT count(*) FROM moderation_decisions")).isEqualTo(decisionsBefore);
        assertThat(outboxTypes()).isEqualTo(outboxBefore);

        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), quietSpot));
        assertThat(openCasesOn(quietSpot)).isZero();
    }

    /**
     * The inbox drops a redelivered ParkingSpotCreated, and a second event about the same spot keeps
     * the first owner row. After the owner's erasure, neither a redelivery nor a copy with a new event
     * id brings the owner's id back or changes anything.
     */
    @Test
    void aDuplicateParkingSpotCreatedChangesNothing() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        ParkingSpotCreatedEvent event = created(spot, owner);

        spotCreated.handle(event);
        spotCreated.handle(event);
        spotCreated.handle(new ParkingSpotCreatedEvent(UUID.randomUUID(), spot, UUID.randomUUID(), OPENED));

        assertThat(spotOwner(spot)).isEqualTo(owner + " created=" + CREATED);
        assertThat(count("SELECT count(*) FROM inbox_events WHERE id = ?", event.eventId())).isEqualTo(1L);

        erasure.handle(request(owner));
        Map<String, String> afterErasure = snapshot(List.of(), List.of(spot));
        assertThat(afterErasure.get("failure " + spot)).isEqualTo(ended(CREATED));

        spotCreated.handle(event);
        spotCreated.handle(new ParkingSpotCreatedEvent(UUID.randomUUID(), spot, owner, CREATED));

        assertThat(snapshot(List.of(), List.of(spot))).isEqualTo(afterErasure);
        assertThat(spotOwner(spot)).isNull();
        assertThat(count("SELECT count(*) FROM spot_owners WHERE owner_user_id = ?", owner)).isZero();
    }

    /**
     * The photo's case the AI result opened on the media before #821 linked it to the spot: the spot
     * has its own case, so the photo's case closes on the media, as #814 closes it beside the spot's
     * own case. A photo case linked to another owner's spot, or to no spot, stays open.
     */
    @Test
    void aPhotoCaseLinkedToTheErasedOwnersSpotClosesOnTheMedia() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID media = UUID.randomUUID();
        UUID otherSpot = UUID.randomUUID();
        UUID otherMedia = UUID.randomUUID();
        insertSpotCase(spot, owner, "OPEN", OPENED, OPENED);
        insertSpotCase(otherSpot, UUID.randomUUID(), "OPEN", OPENED, OPENED);
        link(media, spot);
        link(otherMedia, otherSpot);
        UUID photo = insertMediaCase(media, OPENED, UPDATED);
        UUID otherPhoto = insertMediaCase(otherMedia, OPENED, OPENED);
        UUID unlinkedPhoto = insertMediaCase(UUID.randomUUID(), OPENED, OPENED);

        erasure.handle(request(owner));

        assertExpiredWithItsOwnTimes(photo, OWNER_ERASED, UPDATED);
        assertThat(caseRow(photo).target()).isEqualTo("MEDIA " + media);
        assertThat(caseRow(otherPhoto).status()).isEqualTo("OPEN");
        assertThat(caseRow(unlinkedPhoto).status()).isEqualTo("OPEN");
    }

    /**
     * A moderator who still has the case open decides after the erasure: refused with 409
     * {@code CASE_EXPIRED}, from the case list (approve and reject alike) and from the queue, and
     * nothing is recorded or sent, instead of a decision parking-service would drop.
     */
    @Test
    void aLateDecisionOnTheClosedCaseIsRefusedWithCaseExpired() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID moderator = UUID.randomUUID();
        UUID caseId = insertSpotCase(spot, owner, "IN_REVIEW", OPENED, UPDATED);
        erasure.handle(request(owner));
        Map<String, Long> outboxBefore = outboxTypes();
        long decisionsBefore = count("SELECT count(*) FROM moderation_decisions");

        for (ModerationAction action : List.of(ModerationAction.REJECT, ModerationAction.APPROVE)) {
            assertThatThrownBy(() -> service.resolveCase(
                    new ResolveCaseCommand(caseId, moderator, action, "late", false)))
                    .isInstanceOf(ModerationException.class)
                    .extracting(ex -> ((ModerationException) ex).errorCode())
                    .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
        }
        assertThatThrownBy(() -> service.decideSpotReview(
                new DecideSpotReviewCommand(spot, moderator, ModerationAction.APPROVE, "late")))
                .isInstanceOf(ModerationException.class)
                .extracting(ex -> ((ModerationException) ex).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);

        assertOwnersCaseExpiredWithItsOwnTimes(caseId, OWNER_ERASED, UPDATED);
        assertThat(count("SELECT count(*) FROM moderation_decisions")).isEqualTo(decisionsBefore);
        assertThat(outboxTypes()).isEqualTo(outboxBefore);
    }

    /**
     * The decision loaded the case before the erasure committed. It waits for the spot's lock the
     * erasure holds, then sees the spot's recorded end and is refused instead of being recorded.
     */
    @Test
    void aDecisionWaitingForTheSpotsLockDuringTheErasureIsRefused() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID caseId = insertSpotCase(spot, owner, "OPEN", OPENED, OPENED);
        AtomicReference<ModerationException> refused = new AtomicReference<>();

        boolean decisionWaited = raceAgainstAnOpenTransaction(
                () -> erasure.handle(request(owner)),
                () -> {
                    try {
                        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(),
                                ModerationAction.REJECT, "racing the erasure", false));
                    } catch (ModerationException ex) {
                        refused.set(ex);
                    }
                });

        assertThat(decisionWaited).isTrue();
        assertThat(refused.get()).isNotNull();
        assertThat(refused.get().errorCode()).isEqualTo(ModerationErrorCode.CASE_EXPIRED);
        assertOwnersCaseExpiredWithItsOwnTimes(caseId, OWNER_ERASED, OPENED);
        assertThat(count("SELECT count(*) FROM moderation_decisions WHERE case_id = ?", caseId)).isZero();
    }

    /** The other order: a decision holds the spot's lock. The erasure waits, then leaves the decided case as it is. */
    @Test
    void anErasureWaitingForADecisionLeavesTheDecidedCaseAlone() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID caseId = insertSpotCase(spot, owner, "OPEN", OPENED, OPENED);

        boolean erasureWaited = raceAgainstAnOpenTransaction(
                () -> service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(),
                        ModerationAction.REJECT, "decided first", false)),
                () -> erasure.handle(request(owner)));

        assertThat(erasureWaited).isTrue();
        CaseRow decided = caseRow(caseId);
        assertThat(decided.status()).isEqualTo("RESOLVED");
        assertThat(decided.expiryReason()).isNull();
        assertThat(decided.owner()).isEqualTo(SENTINEL);
        // Still the erased owner's spot: recorded as ended (at the case's opening, the time the erasure
        // found it with), so no later decision or case reaches it.
        assertThat(failure(spot)).isEqualTo(ended(OPENED));
    }

    /**
     * A redelivered request, a coordinator replay and a restore replay run the same erase: they
     * change nothing more. A restored backup from before the erasure brings back the owner's open
     * case, the owner row of a spot in review and that spot's open AI case: the restore replay closes
     * them the same way and deletes the owner row again.
     */
    @Test
    void aRepeatedErasureChangesNothingAndARestoreReplayClosesARestoredCase() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID media = UUID.randomUUID();
        UUID aiSpot = UUID.randomUUID();
        UUID caseId = insertSpotCase(spot, owner, "IN_REVIEW", OPENED, UPDATED);
        link(media, spot);
        UUID photo = insertMediaCase(media, OPENED, UPDATED);
        spotCreated.handle(created(aiSpot, owner));
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), aiSpot));
        UUID aiCase = openCaseOn(aiSpot);
        UserErasureRequestedEvent request = request(owner);
        erasure.handle(request);
        List<UUID> cases = List.of(caseId, photo, aiCase);
        List<UUID> spots = List.of(spot, aiSpot);
        Map<String, String> afterFirst = snapshot(cases, spots);
        assertThat(caseRow(aiCase).status()).isEqualTo("EXPIRED");

        erasure.handle(request);
        erasure.handle(new UserErasureRequestedEvent(UUID.randomUUID(), request.erasureRequestId(), owner,
                Instant.now()));
        erasure.replayForRestore(restoreReplay(owner));

        assertThat(snapshot(cases, spots)).isEqualTo(afterFirst);
        assertThat(spotOwner(aiSpot)).isNull();

        UUID restoredSpot = UUID.randomUUID();
        UUID restored = insertSpotCase(restoredSpot, owner, "OPEN", OPENED, UPDATED);
        UUID restoredAiSpot = UUID.randomUUID();
        insertSpotOwner(restoredAiSpot, owner, CREATED);
        UUID restoredAiCase = insertSpotCase(restoredAiSpot, null, "OPEN", OPENED, UPDATED);
        erasure.replayForRestore(restoreReplay(owner));

        assertOwnersCaseExpiredWithItsOwnTimes(restored, OWNER_ERASED, UPDATED);
        assertThat(failure(restoredSpot)).isEqualTo(ended(UPDATED));
        assertExpiredWithItsOwnTimes(restoredAiCase, OWNER_ERASED, UPDATED);
        assertThat(failure(restoredAiSpot)).isEqualTo(ended(UPDATED));
        assertThat(lockCreatedAt(restoredAiSpot)).isEqualTo(CREATED);
        assertThat(spotOwner(restoredAiSpot)).isNull();
    }

    /**
     * #816 / #837 rule: the tombstone keeps the user id with the erasure time and is never purged,
     * so no row erasure writes may carry that time. Every timestamp on the rows this erasure closed
     * or created is one moderation already had for the cases and spots (a case's own times, a spot's
     * creation), from before the erasure started.
     */
    @Test
    void nothingTheErasureWritesCarriesTheTimeOfTheErasure() {
        UUID owner = UUID.randomUUID();
        UUID openSpot = UUID.randomUUID();
        UUID inReviewSpot = UUID.randomUUID();
        UUID media = UUID.randomUUID();
        UUID open = insertSpotCase(openSpot, owner, "OPEN", OPENED, OPENED);
        UUID inReview = insertSpotCase(inReviewSpot, owner, "IN_REVIEW", OPENED, UPDATED);
        link(media, inReviewSpot);
        UUID photo = insertMediaCase(media, OPENED, UPDATED);
        UUID quietSpot = UUID.randomUUID();
        UUID aiSpot = UUID.randomUUID();
        spotCreated.handle(created(quietSpot, owner));
        spotCreated.handle(created(aiSpot, owner));
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), aiSpot));
        UUID aiCase = openCaseOn(aiSpot);
        Instant started = Instant.now();

        erasure.handle(request(owner));

        Instant erasedAt = instant("SELECT erased_at FROM erased_user_tombstones WHERE auth_user_id = ?", owner);
        List<Instant> written = new ArrayList<>();
        for (UUID caseId : List.of(open, inReview, photo, aiCase)) {
            CaseRow row = caseRow(caseId);
            assertThat(row.status()).isEqualTo("EXPIRED");
            written.add(row.openedAt());
            written.add(row.updatedAt());
            written.add(row.resolvedAt());
        }
        for (UUID spot : List.of(openSpot, inReviewSpot, quietSpot, aiSpot)) {
            written.add(instant("SELECT failed_at FROM spot_review_failures WHERE parking_spot_id = ?", spot));
            written.add(instant("SELECT recorded_at FROM spot_review_failures WHERE parking_spot_id = ?", spot));
            written.add(lockCreatedAt(spot));
        }
        assertThat(written).hasSize(24).doesNotContainNull().doesNotContain(erasedAt)
                .allSatisfy(time -> assertThat(time).isBefore(started));
    }

    /**
     * Cases an erasure left open before this fix: their owner id is already the sentinel. V19 closes
     * them, and the photo cases linked to their spots, the way erasure now does, with no time of its
     * own. A spot that already has a recorded failure keeps it, and its case closes with that
     * reason. Every other case is left alone, including an open spot case that carries no owner id
     * (the remaining gap: nothing in this database says whose spot that is). Running it again
     * changes nothing.
     */
    @Test
    void theV19MigrationClosesTheCasesEarlierErasuresLeftOpen() {
        UUID openSpot = UUID.randomUUID();
        UUID inReviewSpot = UUID.randomUUID();
        UUID failedSpot = UUID.randomUUID();
        UUID decidedSpot = UUID.randomUUID();
        UUID media = UUID.randomUUID();
        UUID open = insertSpotCase(openSpot, SENTINEL, "OPEN", OPENED, OPENED);
        UUID inReview = insertSpotCase(inReviewSpot, SENTINEL, "IN_REVIEW", OPENED, UPDATED);
        UUID alreadyFailed = insertSpotCase(failedSpot, SENTINEL, "OPEN", OPENED, UPDATED);
        insertFailure(failedSpot, "STALE_BEFORE_PUBLICATION", OPENED);
        UUID decided = insertDecidedSpotCase(decidedSpot, SENTINEL);
        link(media, openSpot);
        UUID photo = insertMediaCase(media, OPENED, UPDATED);
        UUID bystander = insertSpotCase(UUID.randomUUID(), UUID.randomUUID(), "OPEN", OPENED, OPENED);
        UUID withoutOwner = insertSpotCase(UUID.randomUUID(), null, "OPEN", OPENED, OPENED);
        assertThat(count("SELECT count(*) FROM flyway_schema_history WHERE version = '19' AND success"))
                .isEqualTo(1L);
        Map<String, Long> outboxBefore = outboxTypes();

        runV19();

        assertExpiredWithItsOwnTimes(open, OWNER_ERASED, OPENED);
        assertExpiredWithItsOwnTimes(inReview, OWNER_ERASED, UPDATED);
        assertExpiredWithItsOwnTimes(photo, OWNER_ERASED, UPDATED);
        assertThat(caseRow(photo).target()).isEqualTo("MEDIA " + media);
        assertExpiredWithItsOwnTimes(alreadyFailed, "STALE_BEFORE_PUBLICATION", UPDATED);
        assertThat(failure(openSpot)).isEqualTo(OWNER_ERASED + " failed=" + OPENED + " recorded=" + OPENED);
        assertThat(failure(inReviewSpot)).isEqualTo(OWNER_ERASED + " failed=" + UPDATED + " recorded=" + UPDATED);
        assertThat(failure(failedSpot))
                .isEqualTo("STALE_BEFORE_PUBLICATION failed=" + OPENED + " recorded=" + OPENED);
        assertThat(lockCreatedAt(openSpot)).isEqualTo(OPENED);
        assertThat(lockCreatedAt(inReviewSpot)).isEqualTo(OPENED);
        assertThat(caseRow(decided).status()).isEqualTo("RESOLVED");
        assertThat(caseRow(decided).version()).isZero();
        assertThat(caseRow(bystander).status()).isEqualTo("OPEN");
        assertThat(caseRow(withoutOwner).status()).isEqualTo("OPEN");
        assertThat(outboxTypes()).isEqualTo(outboxBefore);
        // The runbook's check: no spot case of an erased owner is open any more.
        assertThat(count("""
                SELECT count(*) FROM moderation_cases
                WHERE target_type = 'PARKING_SPOT' AND status IN ('OPEN', 'IN_REVIEW') AND owner_user_id = ?
                """, SENTINEL)).isZero();

        List<UUID> all = List.of(open, inReview, alreadyFailed, decided, photo, bystander, withoutOwner);
        List<UUID> spots = List.of(openSpot, inReviewSpot, failedSpot, decidedSpot);
        Map<String, String> afterFirstRun = snapshot(all, spots);
        runV19();
        assertThat(snapshot(all, spots)).isEqualTo(afterFirstRun);
    }

    // --- helpers ---

    private static ParkingSpotCreatedEvent created(UUID spot, UUID owner) {
        return new ParkingSpotCreatedEvent(UUID.randomUUID(), spot, owner, CREATED);
    }

    /** An AI result that opens a case on the spot, with no owner id (a legal-risk warning). */
    private static AiValidationCompletedEvent legalRiskWarning(UUID media, UUID spot) {
        return new AiValidationCompletedEvent(UUID.randomUUID(), media, spot, "WARNING", 70, 55, 80, 70,
                List.of("FIRE_HYDRANT"), Instant.now());
    }

    // --- parking-service's one-off OWNER_ERASED re-emission for the spots before V20 (#841) ---

    /**
     * The remaining gap of the erasure: spots created before V20 have no spot_owners row, and the
     * cases an AI result or a report opened on them carry no owner id, so the owner's erasure leaves
     * them open. parking-service then re-emits each sentinel spot's end as ParkingSpotReviewFailed,
     * reason OWNER_ERASED, at the time its status history records (never the clock or the erasure
     * time). moderation-service closes each spot as the owner's erasure would have: the AI case on the
     * spot in review, the report's case on the published spot and the photo case linked to the spot
     * close as EXPIRED at their own last change, each spot is recorded as ended at the latest time
     * moderation had for it, a spot without a case at the time parking sent, and a late decision is
     * refused with CASE_EXPIRED. Nobody decided: no decision, no event.
     */
    @Test
    void theOwnerErasedReemissionClosesTheCasesOfSpotsTheErasureCouldNotReach() {
        UUID owner = UUID.randomUUID();
        UUID inReviewSpot = UUID.randomUUID();
        UUID publishedSpot = UUID.randomUUID();
        UUID quietSpot = UUID.randomUUID();
        UUID photoMedia = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), inReviewSpot));
        service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT,
                publishedSpot, ModerationReason.PRIVATE_PROPERTY, "blocks a driveway"));
        link(photoMedia, inReviewSpot);
        UUID photo = insertMediaCase(photoMedia, OPENED, UPDATED);
        UUID aiCase = openCaseOn(inReviewSpot);
        UUID reportCase = openCaseOn(publishedSpot);
        erasure.handle(request(owner));
        // The gap: nothing told moderation-service these spots were the owner's.
        assertThat(caseRow(aiCase).status()).isEqualTo("OPEN");
        assertThat(caseRow(reportCase).status()).isEqualTo("OPEN");
        assertThat(caseRow(photo).status()).isEqualTo("OPEN");
        CaseRow aiBefore = caseRow(aiCase);
        CaseRow reportBefore = caseRow(reportCase);
        Map<String, Long> outboxBefore = outboxTypes();
        long decisionsBefore = count("SELECT count(*) FROM moderation_decisions");

        service.handleParkingSpotReviewFailed(ownerErased(inReviewSpot, "PENDING_REVIEW"));
        service.handleParkingSpotReviewFailed(ownerErased(publishedSpot, "ACTIVE"));
        service.handleParkingSpotReviewFailed(ownerErased(quietSpot, "ACTIVE"));

        assertClosedWithoutDecision(aiCase, OWNER_ERASED, aiBefore);
        assertClosedWithoutDecision(reportCase, OWNER_ERASED, reportBefore);
        assertExpiredWithItsOwnTimes(photo, OWNER_ERASED, UPDATED);
        assertThat(caseRow(photo).target()).isEqualTo("MEDIA " + photoMedia);
        assertThat(caseRow(aiCase).owner()).isNull();
        assertThat(caseRow(reportCase).owner()).isNull();
        // The spots' own cases changed after the end parking recorded, so each keeps its latest time.
        assertThat(failure(inReviewSpot)).isEqualTo(ended(lastChange(aiBefore)));
        assertThat(failure(publishedSpot)).isEqualTo(ended(lastChange(reportBefore)));
        assertThat(failure(quietSpot)).isEqualTo(ended(SPOT_ENDED));
        assertThat(lockCreatedAt(quietSpot)).isEqualTo(SPOT_ENDED);
        assertThat(count("SELECT count(*) FROM moderation_decisions")).isEqualTo(decisionsBefore);
        assertThat(outboxTypes()).isEqualTo(outboxBefore);

        for (ModerationAction action : List.of(ModerationAction.REJECT, ModerationAction.APPROVE)) {
            assertThatThrownBy(() -> service.resolveCase(
                    new ResolveCaseCommand(aiCase, UUID.randomUUID(), action, "late", false)))
                    .isInstanceOf(ModerationException.class)
                    .extracting(ex -> ((ModerationException) ex).errorCode())
                    .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
        }
        assertThatThrownBy(() -> service.decideSpotReview(
                new DecideSpotReviewCommand(inReviewSpot, UUID.randomUUID(), ModerationAction.APPROVE, "late")))
                .isInstanceOf(ModerationException.class)
                .extracting(ex -> ((ModerationException) ex).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
        // A late AI result opens nothing on the ended spot.
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), quietSpot));
        assertThat(openCasesOn(quietSpot)).isZero();
    }

    /**
     * Running the re-emission again is idempotent: the same event (same fixed event id) is dropped
     * by the inbox, and another event about the same spot finds the spot recorded and its cases
     * closed. A spot the owner's erasure already closed (it knew the owner from ParkingSpotCreated)
     * keeps what the erasure wrote.
     */
    @Test
    void aRepeatedOwnerErasedReemissionChangesNothing() {
        UUID owner = UUID.randomUUID();
        UUID preV20Spot = UUID.randomUUID();
        UUID knownSpot = UUID.randomUUID();
        spotCreated.handle(created(knownSpot, owner));
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), preV20Spot));
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), knownSpot));
        UUID preV20Case = openCaseOn(preV20Spot);
        UUID knownCase = openCaseOn(knownSpot);
        erasure.handle(request(owner));
        Map<String, String> knownAfterErasure = snapshot(List.of(knownCase), List.of(knownSpot));
        ParkingSpotReviewFailedEvent preV20 = ownerErased(preV20Spot, "PENDING_REVIEW");
        service.handleParkingSpotReviewFailed(preV20);
        service.handleParkingSpotReviewFailed(ownerErased(knownSpot, "PENDING_REVIEW"));
        Map<String, String> afterFirst = snapshot(List.of(preV20Case, knownCase), List.of(preV20Spot, knownSpot));
        assertThat(caseRow(preV20Case).status()).isEqualTo("EXPIRED");
        assertThat(snapshot(List.of(knownCase), List.of(knownSpot))).isEqualTo(knownAfterErasure);
        Map<String, Long> outboxBefore = outboxTypes();

        service.handleParkingSpotReviewFailed(preV20); // the same event again
        service.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(UUID.randomUUID(), preV20Spot, null,
                "PENDING_REVIEW", OWNER_ERASED, SPOT_ENDED.plusSeconds(60))); // another event about the spot

        assertThat(snapshot(List.of(preV20Case, knownCase), List.of(preV20Spot, knownSpot))).isEqualTo(afterFirst);
        assertThat(outboxTypes()).isEqualTo(outboxBefore);
    }

    /**
     * A spot whose review had already failed for another reason (here STALE_BEFORE_PUBLICATION) before
     * its owner was erased, with a case still open on it and on its linked photo. The OWNER_ERASED
     * re-emission keeps the first failure as it was recorded, and closes the open cases with that
     * reason, at their own last change, as #814 and the owner's erasure do. A late decision is refused.
     */
    @Test
    void anOwnerErasedReemissionKeepsTheSpotsEarlierFailureAndExpiresItsCasesWithThatReason() {
        UUID spot = UUID.randomUUID();
        UUID media = UUID.randomUUID();
        UUID spotCase = insertSpotCase(spot, null, "OPEN", OPENED, UPDATED);
        insertFailure(spot, "STALE_BEFORE_PUBLICATION", OPENED);
        link(media, spot);
        UUID photo = insertMediaCase(media, OPENED, UPDATED);
        Map<String, Long> outboxBefore = outboxTypes();
        long decisionsBefore = count("SELECT count(*) FROM moderation_decisions");

        service.handleParkingSpotReviewFailed(ownerErased(spot, "PENDING_REVIEW"));

        assertThat(failure(spot)).isEqualTo("STALE_BEFORE_PUBLICATION failed=" + OPENED + " recorded=" + OPENED);
        assertExpiredWithItsOwnTimes(spotCase, "STALE_BEFORE_PUBLICATION", UPDATED);
        assertExpiredWithItsOwnTimes(photo, "STALE_BEFORE_PUBLICATION", UPDATED);
        assertThat(caseRow(photo).target()).isEqualTo("MEDIA " + media);
        assertThat(count("SELECT count(*) FROM moderation_decisions")).isEqualTo(decisionsBefore);
        assertThat(outboxTypes()).isEqualTo(outboxBefore);
        assertThatThrownBy(() -> service.resolveCase(
                new ResolveCaseCommand(spotCase, UUID.randomUUID(), ModerationAction.REJECT, "late", false)))
                .isInstanceOf(ModerationException.class)
                .extracting(ex -> ((ModerationException) ex).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
    }

    /**
     * #816 / #837 rule for the re-emission: nothing moderation-service writes for it carries the time
     * of the erasure, nor the clock at which the event arrived. Every timestamp on the rows it closed
     * or created is one moderation already had (a case's own times) or the spot's end parking-service
     * sent, from before the erasure.
     */
    @Test
    void nothingTheOwnerErasedReemissionWritesCarriesTheTimeOfTheErasure() {
        UUID owner = UUID.randomUUID();
        UUID aiSpot = UUID.randomUUID();
        UUID quietSpot = UUID.randomUUID();
        UUID media = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), aiSpot));
        link(media, aiSpot);
        UUID photo = insertMediaCase(media, OPENED, UPDATED);
        UUID aiCase = openCaseOn(aiSpot);
        erasure.handle(request(owner));
        Instant erasedAt = instant("SELECT erased_at FROM erased_user_tombstones WHERE auth_user_id = ?", owner);
        Instant started = Instant.now();

        service.handleParkingSpotReviewFailed(ownerErased(aiSpot, "PENDING_REVIEW"));
        service.handleParkingSpotReviewFailed(ownerErased(quietSpot, "ACTIVE"));

        List<Instant> written = new ArrayList<>();
        for (UUID caseId : List.of(aiCase, photo)) {
            CaseRow row = caseRow(caseId);
            assertThat(row.status()).isEqualTo("EXPIRED");
            written.add(row.openedAt());
            written.add(row.updatedAt());
            written.add(row.resolvedAt());
        }
        for (UUID spot : List.of(aiSpot, quietSpot)) {
            written.add(instant("SELECT failed_at FROM spot_review_failures WHERE parking_spot_id = ?", spot));
            written.add(instant("SELECT recorded_at FROM spot_review_failures WHERE parking_spot_id = ?", spot));
            written.add(lockCreatedAt(spot));
        }
        assertThat(written).hasSize(12).doesNotContainNull().doesNotContain(erasedAt)
                .allSatisfy(time -> assertThat(time).isBefore(started));
    }

    /** parking-service's re-emitted end of an erased owner's spot: the sentinel's, at {@link #SPOT_ENDED}. */
    private static ParkingSpotReviewFailedEvent ownerErased(UUID spot, String previousStatus) {
        return new ParkingSpotReviewFailedEvent(UUID.nameUUIDFromBytes(("owner-erased|" + spot).getBytes()), spot,
                null, previousStatus, OWNER_ERASED, SPOT_ENDED);
    }

    private UUID openCaseOn(UUID spot) {
        return jdbc.queryForObject("""
                SELECT id FROM moderation_cases
                WHERE target_type = 'PARKING_SPOT' AND target_id = ? AND status IN ('OPEN', 'IN_REVIEW')
                """, UUID.class, spot);
    }

    private long openCasesOn(UUID spot) {
        return count("""
                SELECT count(*) FROM moderation_cases
                WHERE target_type = 'PARKING_SPOT' AND target_id = ? AND status IN ('OPEN', 'IN_REVIEW')
                """, spot);
    }

    /** The spot's owner row as text, or null when it has none. */
    private String spotOwner(UUID spot) {
        return jdbc.query("SELECT owner_user_id, created_at FROM spot_owners WHERE parking_spot_id = ?",
                (rs, rowNum) -> rs.getObject("owner_user_id", UUID.class) + " created="
                        + toInstant(rs.getTimestamp("created_at")),
                spot).stream().findFirst().orElse(null);
    }

    private void insertSpotOwner(UUID spot, UUID owner, Instant createdAt) {
        jdbc.update("INSERT INTO spot_owners (parking_spot_id, owner_user_id, created_at) VALUES (?, ?, ?)",
                spot, owner, at(createdAt));
    }

    /** The failure recorded for a spot of an erased owner, at the given time. */
    private static String ended(Instant at) {
        return OWNER_ERASED + " failed=" + at + " recorded=" + at;
    }

    private static Instant lastChange(CaseRow row) {
        return row.updatedAt().isAfter(row.openedAt()) ? row.updatedAt() : row.openedAt();
    }

    /** Closed as EXPIRED with the reason, by nobody, at its own last change before, its version bumped. */
    private void assertClosedWithoutDecision(UUID caseId, String reason, CaseRow before) {
        CaseRow row = caseRow(caseId);
        assertThat(row.status()).as("status of " + caseId).isEqualTo("EXPIRED");
        assertThat(row.expiryReason()).as("expiry reason of " + caseId).isEqualTo(reason);
        assertThat(row.resolutionAction()).as("nobody decided " + caseId).isNull();
        assertThat(row.resolvedAt()).as("resolved_at of " + caseId).isEqualTo(lastChange(before));
        assertThat(row.updatedAt()).as("updated_at of " + caseId).isEqualTo(lastChange(before));
        assertThat(row.openedAt()).as("opened_at of " + caseId).isEqualTo(before.openedAt());
        assertThat(row.version()).as("version of " + caseId).isEqualTo(before.version() + 1);
    }

    private void assertExpiredWithItsOwnTimes(UUID caseId, String reason, Instant closedAt) {
        assertExpiredWithItsOwnTimes(caseId, reason, closedAt, 1L);
    }

    /**
     * As {@link #assertExpiredWithItsOwnTimes(UUID, String, Instant)}, for a case that named the erased owner: the
     * erasure also moved its owner id to the sentinel, which gives the case a second new version.
     */
    private void assertOwnersCaseExpiredWithItsOwnTimes(UUID caseId, String reason, Instant closedAt) {
        assertExpiredWithItsOwnTimes(caseId, reason, closedAt, 2L);
        assertThat(caseRow(caseId).owner()).as("owner of " + caseId).isEqualTo(SENTINEL);
    }

    private void assertExpiredWithItsOwnTimes(UUID caseId, String reason, Instant closedAt, long version) {
        CaseRow row = caseRow(caseId);
        assertThat(row.status()).as("status of " + caseId).isEqualTo("EXPIRED");
        assertThat(row.expiryReason()).as("expiry reason of " + caseId).isEqualTo(reason);
        assertThat(row.resolutionAction()).as("nobody decided " + caseId).isNull();
        assertThat(row.resolvedAt()).as("resolved_at of " + caseId).isEqualTo(closedAt);
        assertThat(row.updatedAt()).as("updated_at of " + caseId).isEqualTo(closedAt);
        assertThat(row.openedAt()).as("opened_at of " + caseId).isEqualTo(OPENED);
        // The version bump makes a copy another transaction loaded earlier fail its optimistic lock.
        assertThat(row.version()).as("version of " + caseId).isEqualTo(version);
    }

    private UUID insertSpotCase(UUID spot, UUID owner, String status, Instant openedAt, Instant updatedAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO moderation_cases (id, target_type, target_id, owner_user_id, reason, severity, status,
                    assigned_moderator_id, report_count, opened_at, updated_at, version)
                VALUES (?, 'PARKING_SPOT', ?, ?, 'ILLEGAL_OR_RISKY', 'HIGH', ?, ?, 1, ?, ?, 0)
                """, id, spot, owner, status, "IN_REVIEW".equals(status) ? UUID.randomUUID() : null,
                at(openedAt), at(updatedAt));
        return id;
    }

    private UUID insertDecidedSpotCase(UUID spot, UUID owner) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO moderation_cases (id, target_type, target_id, owner_user_id, reason, severity, status,
                    report_count, resolution_action, opened_at, updated_at, resolved_at, version)
                VALUES (?, 'PARKING_SPOT', ?, ?, 'ILLEGAL_OR_RISKY', 'HIGH', 'RESOLVED', 1, 'REJECT', ?, ?, ?, 0)
                """, id, spot, owner, at(OPENED), at(UPDATED), at(UPDATED));
        return id;
    }

    private UUID insertMediaCase(UUID media, Instant openedAt, Instant updatedAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO moderation_cases (id, target_type, target_id, reason, severity, status,
                    report_count, opened_at, updated_at, version)
                VALUES (?, 'MEDIA', ?, 'NOT_A_PARKING_SPOT', 'HIGH', 'OPEN', 1, ?, ?, 0)
                """, id, media, at(openedAt), at(updatedAt));
        return id;
    }

    private void link(UUID media, UUID spot) {
        jdbc.update("INSERT INTO media_spot_links (media_id, parking_spot_id, linked_at) VALUES (?, ?, ?)",
                media, spot, at(OPENED));
    }

    private void insertFailure(UUID spot, String reason, Instant at) {
        jdbc.update("""
                INSERT INTO spot_review_failures (parking_spot_id, reason, failed_at, recorded_at)
                VALUES (?, ?, ?, ?)
                """, spot, reason, at(at), at(at));
    }

    private record CaseRow(String target, String status, String expiryReason, String resolutionAction, UUID owner,
                           Instant openedAt, Instant updatedAt, Instant resolvedAt, long version) {
    }

    private CaseRow caseRow(UUID caseId) {
        return jdbc.queryForObject("""
                SELECT target_type, target_id, status, expiry_reason, resolution_action, owner_user_id,
                       opened_at, updated_at, resolved_at, version
                FROM moderation_cases WHERE id = ?
                """, (rs, rowNum) -> new CaseRow(
                        rs.getString("target_type") + " " + rs.getObject("target_id", UUID.class),
                        rs.getString("status"), rs.getString("expiry_reason"), rs.getString("resolution_action"),
                        rs.getObject("owner_user_id", UUID.class), toInstant(rs.getTimestamp("opened_at")),
                        toInstant(rs.getTimestamp("updated_at")), toInstant(rs.getTimestamp("resolved_at")),
                        rs.getLong("version")),
                caseId);
    }

    /** The spot's recorded failure as text, or null when it has none. */
    private String failure(UUID spot) {
        return jdbc.query("SELECT reason, failed_at, recorded_at FROM spot_review_failures WHERE parking_spot_id = ?",
                (rs, rowNum) -> rs.getString("reason") + " failed=" + toInstant(rs.getTimestamp("failed_at"))
                        + " recorded=" + toInstant(rs.getTimestamp("recorded_at")),
                spot).stream().findFirst().orElse(null);
    }

    private Instant lockCreatedAt(UUID spot) {
        return jdbc.query("SELECT created_at FROM spot_moderation_locks WHERE parking_spot_id = ?",
                (rs, rowNum) -> toInstant(rs.getTimestamp("created_at")), spot).stream().findFirst().orElse(null);
    }

    /** Everything this fix writes about the given cases and spots, as text. */
    private Map<String, String> snapshot(List<UUID> caseIds, List<UUID> spots) {
        Map<String, String> rows = new LinkedHashMap<>();
        caseIds.forEach(id -> rows.put("case " + id, caseRow(id).toString()));
        spots.forEach(spot -> {
            rows.put("failure " + spot, failure(spot));
            rows.put("lock " + spot, String.valueOf(lockCreatedAt(spot)));
        });
        return rows;
    }

    private Map<String, Long> outboxTypes() {
        Map<String, Long> types = new LinkedHashMap<>();
        jdbc.query("SELECT event_type, count(*) AS n FROM outbox_events GROUP BY event_type ORDER BY event_type",
                rs -> {
                    types.put(rs.getString("event_type"), rs.getLong("n"));
                });
        return types;
    }

    private static Map<String, Long> added(Map<String, Long> before, Map<String, Long> after) {
        Map<String, Long> added = new LinkedHashMap<>();
        after.forEach((type, n) -> {
            long delta = n - before.getOrDefault(type, 0L);
            if (delta != 0) {
                added.put(type, delta);
            }
        });
        return added;
    }

    private long count(String sql, Object... args) {
        return jdbc.queryForObject(sql, Long.class, args);
    }

    private Instant instant(String sql, Object... args) {
        return toInstant(jdbc.queryForObject(sql, Timestamp.class, args));
    }

    private static Instant toInstant(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant();
    }

    private static OffsetDateTime at(Instant instant) {
        return OffsetDateTime.ofInstant(instant, ZoneOffset.UTC);
    }

    private void runV19() {
        new ResourceDatabasePopulator(new ClassPathResource(V19)).execute(dataSource);
    }

    private static UserErasureRequestedEvent request(UUID user) {
        return new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), user, Instant.now());
    }

    private static UserErasureRestoreReplayRequestedEvent restoreReplay(UUID user) {
        return new UserErasureRestoreReplayRequestedEvent(UUID.randomUUID(), UUID.randomUUID(),
                "backup-stamp-2026-12-01", "e".repeat(64), user, Instant.parse("2026-11-30T10:00:00Z"),
                Instant.now());
    }

    /**
     * Runs {@code first} in a transaction that stays open until {@code second}, on another thread,
     * has finished or has waited two seconds; then commits {@code first}. Returns whether
     * {@code second} was still waiting for {@code first} when {@code first} committed.
     */
    private boolean raceAgainstAnOpenTransaction(Runnable first, Runnable second) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CountDownLatch firstRan = new CountDownLatch(1);
            CountDownLatch commitFirst = new CountDownLatch(1);
            Future<?> firstDone = pool.submit(() -> inTransaction(() -> {
                first.run();
                firstRan.countDown();
                awaitUninterruptibly(commitFirst);
            }));
            assertThat(firstRan.await(30, SECONDS)).isTrue();
            Future<?> secondDone = pool.submit(second);
            boolean secondWaited;
            try {
                secondDone.get(2, SECONDS);
                secondWaited = false;
            } catch (TimeoutException stillWaiting) {
                secondWaited = true;
            }
            commitFirst.countDown();
            firstDone.get(30, SECONDS);
            secondDone.get(30, SECONDS);
            return secondWaited;
        } finally {
            pool.shutdownNow();
        }
    }

    private static void awaitUninterruptibly(CountDownLatch latch) {
        try {
            latch.await(30, SECONDS);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        }
    }

    /** The owner known from ParkingSpotCreated cannot report or take the spot; one reporter counts once on its case. */
    @Test
    void theSpotsOwnerCannotReportItAndAReporterFeedsItsCaseOnce() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        jdbc.update("INSERT INTO spot_owners (parking_spot_id, owner_user_id, created_at) VALUES (?, ?, ?)",
                spot, owner, Timestamp.from(CREATED));

        assertThatThrownBy(() -> service.createReport(new CreateReportCommand(owner,
                ModerationTargetType.PARKING_SPOT, spot, ModerationReason.ILLEGAL_OR_RISKY, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);

        UUID reporter = UUID.randomUUID();
        UUID caseId = service.createReport(new CreateReportCommand(reporter, ModerationTargetType.PARKING_SPOT,
                spot, ModerationReason.ILLEGAL_OR_RISKY, "x".repeat(1000))).caseId();
        assertThatThrownBy(() -> service.createReport(new CreateReportCommand(reporter,
                ModerationTargetType.PARKING_SPOT, spot, ModerationReason.FAKE_PHOTO, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.DUPLICATE_REPORT);
        assertThat(count("SELECT report_count FROM moderation_cases WHERE id = ?", caseId)).isEqualTo(1);
        // The owner row answers before parking-service is asked.
        assertThatThrownBy(() -> service.assignCase(caseId, owner))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.OWN_SPOT_DECISION);
    }

    private void inTransaction(Runnable work) {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> work.run());
    }
}
