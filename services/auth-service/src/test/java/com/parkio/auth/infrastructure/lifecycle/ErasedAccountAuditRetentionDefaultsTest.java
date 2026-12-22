package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.parkio.auth.infrastructure.lifecycle.SignInDataRetentionJob.Settings;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.convert.DurationStyle;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * The job ships switched on, in dry run, with 90 days: in its own defaults, in the production
 * {@code application.yml} and in the Compose passthrough, whose {@code :-default} wins in production. The files are
 * read from disk because {@code src/test/resources} has its own {@code application.yml}.
 */
@SpringBootTest
class ErasedAccountAuditRetentionDefaultsTest {

    private static final String PREFIX = "PARKIO_AUTH_ERASED_ACCOUNT_AUDIT_RETENTION";
    private static final Path APPLICATION_YAML = Path.of("src/main/resources/application.yml");
    private static final Path APPS_COMPOSE = Path.of("../../docker/docker-compose.apps.yml");

    @Autowired
    private ErasedAccountAuditRetentionJob job;

    @Autowired
    private MeterRegistry meters;

    @Test
    void theJobStartsInDryRunWithNinetyDays() {
        assertThat(job.settings()).isEqualTo(new Settings(true, true, Duration.ofDays(90), 1000));
        assertThat(meters.find("parkio.auth.erased_account_audit_retention.dry_run_candidates").gauge()).isNotNull();
    }

    @Test
    void theJobRunsOnTheClockOfTheOtherCleanUpJobs() throws Exception {
        assertThat(ErasedAccountAuditRetentionJob.class.getMethod("scheduledRun").getAnnotation(Scheduled.class))
                .isNotNull()
                .extracting(Scheduled::fixedDelayString)
                .isEqualTo("${parkio.lifecycle.retention.fixed-delay-ms:3600000}");
    }

    @Test
    void applicationYamlAndComposeShipTheSameDefaults() throws Exception {
        assertThat(linesAbout(APPLICATION_YAML)).containsExactly(
                "enabled: ${" + PREFIX + "_ENABLED:true}",
                "dry-run: ${" + PREFIX + "_DRY_RUN:true}",
                "retention: ${" + PREFIX + ":P90D}",
                "batch-size: ${" + PREFIX + "_BATCH_SIZE:1000}");
        assertThat(linesAbout(APPS_COMPOSE)).containsExactly(
                PREFIX + "_ENABLED: ${" + PREFIX + "_ENABLED:-true}",
                PREFIX + "_DRY_RUN: ${" + PREFIX + "_DRY_RUN:-true}",
                PREFIX + ": ${" + PREFIX + ":-P90D}",
                PREFIX + "_BATCH_SIZE: ${" + PREFIX + "_BATCH_SIZE:-1000}");
    }

    @Test
    void aPeriodOrBatchThatClearsEverythingAtOnceOrNothingIsRefused() {
        assertThatThrownBy(() -> new Settings(true, false, Duration.ZERO, 1000))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new Settings(true, false, Duration.ofDays(-1), 1000))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new Settings(true, false, Duration.ofDays(90), 0))
                .isInstanceOf(IllegalArgumentException.class);
    }

    /** "180" without a unit is 180 milliseconds to Spring; it would clear every deleted account's rows at once. */
    @Test
    void aPeriodShorterThanThirtyDaysStopsTheServiceFromStarting() {
        Duration withoutAUnit = DurationStyle.detectAndParse("180");
        for (Duration tooShort : List.of(withoutAUnit, Duration.ofDays(30).minusMillis(1))) {
            assertThatThrownBy(() -> jobWith(tooShort))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("at least P30D");
        }
        assertThat(jobWith(Duration.ofDays(30)).settings().retention()).isEqualTo(Duration.ofDays(30));
    }

    private static ErasedAccountAuditRetentionJob jobWith(Duration retention) {
        return new ErasedAccountAuditRetentionJob(null, mock(PlatformTransactionManager.class), Clock.systemUTC(),
                new SimpleMeterRegistry(), new Settings(true, true, retention, 1000));
    }

    private static List<String> linesAbout(Path file) throws Exception {
        return Files.readAllLines(file).stream()
                .map(String::strip)
                .filter(line -> line.contains("${" + PREFIX))
                .toList();
    }
}
