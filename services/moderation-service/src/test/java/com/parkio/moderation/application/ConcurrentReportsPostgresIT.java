package com.parkio.moderation.application;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.moderation.application.command.CreateReportCommand;
import com.parkio.moderation.application.port.SpotSubmitterCheck;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.UserReport;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import com.parkio.moderation.domain.exception.ModerationRateLimitedException;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Reports on the real schema (Flyway, Hibernate validate), with synthetic data only: two serious
 * reports about one account at the same moment count once; staff read the reports behind a case
 * and those that opened no case, without those about their own account or spots; parking-service is
 * asked about a reported spot with no transaction open.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class ConcurrentReportsPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_moderation_reports_it")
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
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private ModerationApplicationService service;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private ReportIntake intake;

    @Autowired
    private SpotOwners spotOwners;

    @Autowired
    private MeterRegistry meters;

    /** Whether a transaction was open each time parking-service was asked. */
    private static final List<Boolean> ASKED_IN_TRANSACTION = Collections.synchronizedList(new ArrayList<>());

    /** parking-service, as a double: it answers 503 for every spot (its kind: SERVER_ERROR). */
    @TestConfiguration
    static class SlowParking {
        @Bean
        @Primary
        SpotSubmitterCheck failingSubmitterCheck() {
            return (spotId, userId) -> {
                ASKED_IN_TRANSACTION.add(TransactionSynchronizationManager.isActualTransactionActive());
                throw new SpotSubmitterCheck.Unavailable(SpotSubmitterCheck.FailureKind.SERVER_ERROR);
            };
        }
    }

    @Test
    void parkingServiceIsAskedWithNoTransactionOpenAndAnUncheckedReportIsCounted() {
        double before = unchecked("SERVER_ERROR");
        ASKED_IN_TRANSACTION.clear();

        UserReport report = intake.file(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT,
                UUID.randomUUID(), ModerationReason.ILLEGAL_OR_RISKY, null));

        assertThat(report.caseId()).isNotNull();
        assertThat(ASKED_IN_TRANSACTION).containsExactly(false);
        assertThat(unchecked("SERVER_ERROR")).isEqualTo(before + 1);
    }

    @Test
    void theStaffListLeavesOutReportsAboutTheViewersAccountSpotsAndPhotosAndOrdersTiesById() {
        UUID viewer = UUID.randomUUID();
        UUID ownSpot = UUID.randomUUID();
        UUID ownSpotPhoto = UUID.randomUUID();
        new TransactionTemplate(transactionManager).executeWithoutResult(
                tx -> spotOwners.recordOwner(ownSpot, viewer, Instant.parse("2026-03-01T07:45:10Z")));
        jdbc.update("INSERT INTO media_spot_links (media_id, parking_spot_id) VALUES (?, ?)", ownSpotPhoto, ownSpot);
        // Known to be the viewer's only through the photo's link to their spot.
        UserReport aboutPhoto = service.createReport(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.MEDIA, ownSpotPhoto, ModerationReason.OLD_PHOTO, "old"));
        // A spot no local record names an owner for: the viewer might own it.
        UserReport aboutUnknownSpot = service.createReport(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.PARKING_SPOT, UUID.randomUUID(), ModerationReason.WRONG_LOCATION, "moved"));
        UserReport aboutAccount = service.createReport(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.USER, viewer, ModerationReason.SPAM_BEHAVIOR, null));
        UserReport aboutSpot = service.createReport(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.PARKING_SPOT, ownSpot, ModerationReason.WRONG_LOCATION, null));
        UserReport first = service.createReport(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.USER, UUID.randomUUID(), ModerationReason.SPAM_BEHAVIOR, null));
        UserReport second = service.createReport(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.USER, UUID.randomUUID(), ModerationReason.SPAM_BEHAVIOR, null));
        // Newer than anything else in the table, and at the same instant: only the id orders them.
        Timestamp same = Timestamp.from(Instant.parse("2099-01-01T00:00:00Z"));
        for (UserReport report : List.of(aboutAccount, aboutSpot, aboutPhoto, aboutUnknownSpot, first, second)) {
            jdbc.update("UPDATE user_reports SET created_at = ? WHERE id = ?", same, report.id());
        }
        List<UUID> tied = new ArrayList<>(List.of(first.id(), second.id(), aboutUnknownSpot.id()));
        tied.sort(SpotOwners.SPOT_LOCK_ORDER); // PostgreSQL's uuid order

        // The hidden reports are left out before paging: three pages of one hold exactly the visible ties.
        for (int page = 0; page < 3; page++) {
            assertThat(service.listReports(true, viewer, false, page, 1)).extracting(l -> l.report().id())
                    .containsExactly(tied.get(page));
        }
        assertThat(service.listReports(true, viewer, false, 0, 3)).extracting(l -> l.report().id())
                .containsExactlyElementsOf(tied);
        assertThat(service.listReports(false, viewer, false, 0, 200)).extracting(l -> l.report().id())
                .doesNotContain(aboutAccount.id(), aboutSpot.id(), aboutPhoto.id());
        // The unknown spot's report is listed, but a moderator does not learn who wrote it.
        assertThat(service.listReports(true, viewer, false, 0, 3))
                .filteredOn(l -> l.report().id().equals(aboutUnknownSpot.id()))
                .singleElement().satisfies(l -> assertThat(l.reporterWithheld()).isTrue());
        assertThat(service.listReports(true, viewer, false, 0, 3))
                .filteredOn(l -> !l.report().id().equals(aboutUnknownSpot.id()))
                .allSatisfy(l -> assertThat(l.reporterWithheld()).isFalse());
        // A super admin sees the reports about their account and the unknown spot's in full, never those
        // about their own spots or photos of them.
        assertThat(service.listReports(false, viewer, true, 0, 200)).extracting(l -> l.report().id())
                .contains(aboutAccount.id(), aboutUnknownSpot.id())
                .doesNotContain(aboutSpot.id(), aboutPhoto.id());
        assertThat(service.listReports(true, viewer, true, 0, 3))
                .allSatisfy(l -> assertThat(l.reporterWithheld()).isFalse());
    }

    @Test
    void twoSeriousReportsByOneReporterAtOnceFeedTheAccountsCaseOnce() throws Exception {
        UUID reporter = UUID.randomUUID();
        UUID account = UUID.randomUUID();
        CountDownLatch firstReported = new CountDownLatch(1);
        CountDownLatch releaseFirst = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            // The first report stays uncommitted until the second one has had time to run.
            Future<UserReport> first = pool.submit(() -> new TransactionTemplate(transactionManager).execute(tx -> {
                UserReport report = service.createReport(new CreateReportCommand(reporter,
                        ModerationTargetType.USER, account, ModerationReason.ABUSE_REPORT, "first"));
                firstReported.countDown();
                await(releaseFirst);
                return report;
            }));
            assertThat(firstReported.await(30, SECONDS)).isTrue();
            Future<UserReport> second = pool.submit(() -> service.createReport(new CreateReportCommand(reporter,
                    ModerationTargetType.USER, account, ModerationReason.FAKE_PHOTO, "second")));

            assertThatThrownBy(() -> second.get(1, SECONDS)).isInstanceOf(TimeoutException.class);
            releaseFirst.countDown();

            assertThat(first.get(30, SECONDS).caseId()).isNotNull();
            assertThatThrownBy(() -> second.get(30, SECONDS))
                    .isInstanceOf(ExecutionException.class)
                    .cause()
                    .isInstanceOf(ModerationException.class)
                    .extracting(e -> ((ModerationException) e).errorCode())
                    .isEqualTo(ModerationErrorCode.DUPLICATE_REPORT);
        } finally {
            releaseFirst.countDown();
            pool.shutdownNow();
        }

        assertThat(jdbc.queryForList(
                "SELECT report_count FROM moderation_cases WHERE target_type = 'USER' AND target_id = ?",
                Integer.class, account)).containsExactly(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM user_reports WHERE target_id = ?",
                Long.class, account)).isEqualTo(1L);
    }

    @Test
    void staffReadTheReportsBehindACaseAndThoseThatOpenedNoCase() {
        UUID account = UUID.randomUUID();
        UUID firstReporter = UUID.randomUUID();
        UUID secondReporter = UUID.randomUUID();
        UserReport first = service.createReport(new CreateReportCommand(firstReporter, ModerationTargetType.USER,
                account, ModerationReason.ABUSE_REPORT, "insults in the description"));
        UserReport second = service.createReport(new CreateReportCommand(secondReporter, ModerationTargetType.USER,
                account, ModerationReason.ABUSE_REPORT, null));
        UserReport caseless = service.createReport(new CreateReportCommand(firstReporter, ModerationTargetType.USER,
                UUID.randomUUID(), ModerationReason.SPAM_BEHAVIOR, "spam"));

        UUID staff = UUID.randomUUID();
        assertThat(service.listCaseReports(first.caseId(), staff, false, null, null))
                .extracting(UserReport::id)
                .containsExactlyInAnyOrder(first.id(), second.id());
        assertThat(service.listCaseReports(first.caseId(), staff, false, 0, 1)).hasSize(1);
        assertThat(service.listReports(true, staff, false, null, null)).extracting(l -> l.report().id())
                .contains(caseless.id())
                .doesNotContain(first.id(), second.id());
        assertThat(service.listReports(false, staff, false, null, null)).extracting(l -> l.report().id())
                .contains(first.id(), second.id(), caseless.id());
    }

    private double unchecked(String failure) {
        return meters.counter("parkio.moderation.report.unchecked", "failure", failure).count();
    }

    /**
     * Owner decision D-P6: the limit of 30 reports in 24 hours holds when one user's reports arrive at once. The
     * second waits for the reporter's lock, then counts the first and is refused with the time until the oldest
     * report in the window leaves it.
     */
    @Test
    void oneUsersReportsAtOnceStopAtTheLimit() throws Exception {
        UUID reporter = UUID.randomUUID();
        Instant now = Instant.now();
        for (int minutes = 1; minutes < 30; minutes++) {
            insertReport(reporter, now.minus(Duration.ofMinutes(minutes)));
        }
        // Older than the window: it does not count.
        insertReport(reporter, now.minus(Duration.ofHours(25)));
        CountDownLatch thirtiethFiled = new CountDownLatch(1);
        CountDownLatch releaseThirtieth = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<UserReport> thirtieth = pool.submit(() -> new TransactionTemplate(transactionManager).execute(tx -> {
                UserReport report = service.createReport(new CreateReportCommand(reporter,
                        ModerationTargetType.PARKING_SPOT, UUID.randomUUID(), ModerationReason.OLD_PHOTO, null));
                thirtiethFiled.countDown();
                await(releaseThirtieth);
                return report;
            }));
            assertThat(thirtiethFiled.await(30, SECONDS)).isTrue();
            Future<UserReport> thirtyFirst = pool.submit(() -> service.createReport(new CreateReportCommand(reporter,
                    ModerationTargetType.PARKING_SPOT, UUID.randomUUID(), ModerationReason.OLD_PHOTO, null)));

            assertThatThrownBy(() -> thirtyFirst.get(1, SECONDS)).isInstanceOf(TimeoutException.class);
            releaseThirtieth.countDown();

            assertThat(thirtieth.get(30, SECONDS)).isNotNull();
            assertThatThrownBy(() -> thirtyFirst.get(30, SECONDS))
                    .isInstanceOf(ExecutionException.class)
                    .cause()
                    .isInstanceOfSatisfying(ModerationRateLimitedException.class, limited -> assertThat(
                            limited.retryAfter()).isBetween(Duration.ofHours(23), Duration.ofMinutes(24 * 60 - 28)));
        } finally {
            releaseThirtieth.countDown();
            pool.shutdownNow();
        }

        assertThat(jdbc.queryForObject("SELECT count(*) FROM user_reports WHERE reporter_user_id = ?",
                Long.class, reporter)).isEqualTo(31L);
    }

    private void insertReport(UUID reporter, Instant createdAt) {
        jdbc.update("""
                INSERT INTO user_reports (id, reporter_user_id, target_type, target_id, reason, created_at)
                VALUES (?, ?, 'PARKING_SPOT', ?, 'OLD_PHOTO', ?)
                """, UUID.randomUUID(), reporter, UUID.randomUUID(), Timestamp.from(createdAt));
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(30, SECONDS)) {
                throw new IllegalStateException("not released");
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(ex);
        }
    }
}
