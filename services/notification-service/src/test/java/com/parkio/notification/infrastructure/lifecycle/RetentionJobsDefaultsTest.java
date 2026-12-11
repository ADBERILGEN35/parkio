package com.parkio.notification.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.notification.infrastructure.lifecycle.BatchedRetentionJob.RetentionSettings;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/**
 * D-P1: both deleting jobs ship switched on and in dry run, with the decided periods (notifications 90 days,
 * delivery attempts 30 days), and expose their dry-run gauges under the names C18 gives.
 */
@SpringBootTest
class RetentionJobsDefaultsTest {

    @Autowired
    private NotificationRetentionJob notifications;

    @Autowired
    private DeliveryAttemptRetentionJob attempts;

    @Autowired
    private MeterRegistry meters;

    @Test
    void bothJobsStartInDryRunWithTheDecidedPeriods() {
        assertThat(notifications.settings()).isEqualTo(new RetentionSettings(true, true, Duration.ofDays(90), 500));
        assertThat(notifications.appealWindow()).isEqualTo(Duration.ofDays(30));
        assertThat(attempts.settings()).isEqualTo(new RetentionSettings(true, true, Duration.ofDays(30), 500));
        assertThat(meters.find("parkio.notification.notification_retention.dry_run_candidates").gauge()).isNotNull();
        assertThat(meters.find("parkio.notification.delivery_attempt_retention.dry_run_candidates").gauge())
                .isNotNull();
    }
}
