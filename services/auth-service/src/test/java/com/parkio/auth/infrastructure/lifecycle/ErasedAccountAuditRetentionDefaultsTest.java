package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.auth.infrastructure.lifecycle.SignInDataRetentionJob.Settings;
import io.micrometer.core.instrument.MeterRegistry;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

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

    private static List<String> linesAbout(Path file) throws Exception {
        return Files.readAllLines(file).stream()
                .map(String::strip)
                .filter(line -> line.contains("${" + PREFIX))
                .toList();
    }
}
