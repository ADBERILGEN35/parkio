package com.parkio.moderation.application;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.moderation.application.command.CreateReportCommand;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.UserReport;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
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
 * Reports on the real schema (Flyway, Hibernate validate), with synthetic data only: two serious
 * reports about one account at the same moment count once, and staff read the reports behind a
 * case and those that opened no case.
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

        assertThat(service.listCaseReports(first.caseId(), null, null))
                .extracting(UserReport::id)
                .containsExactlyInAnyOrder(first.id(), second.id());
        assertThat(service.listCaseReports(first.caseId(), 0, 1)).hasSize(1);
        assertThat(service.listReports(true, null, null)).extracting(UserReport::id)
                .contains(caseless.id())
                .doesNotContain(first.id(), second.id());
        assertThat(service.listReports(false, null, null)).extracting(UserReport::id)
                .contains(first.id(), second.id(), caseless.id());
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
