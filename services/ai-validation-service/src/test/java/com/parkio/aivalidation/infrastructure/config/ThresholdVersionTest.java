package com.parkio.aivalidation.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/**
 * The threshold version gates reuse of stored results. Removing the unread top-level accept and
 * reject settings must not change it: production ran the reject setting at 0.70, so the version
 * keeps that value as a fixed last field.
 */
class ThresholdVersionTest {

    @Test
    void theVersionProductionStoredIsUnchanged() {
        assertThat(new VisionProperties().getThresholdVersion())
                .isEqualTo("acc0.45-rej0.30-p0.25-o0.95-i0.95-u0.70");
    }

    @Test
    void aDecisionThresholdChangeStillChangesTheVersion() {
        VisionProperties properties = new VisionProperties();
        properties.getDecision().setClearlyIrrelevantRejectConfidence(0.90);

        assertThat(properties.getThresholdVersion()).isEqualTo("acc0.45-rej0.30-p0.25-o0.90-i0.95-u0.70");
    }
}
