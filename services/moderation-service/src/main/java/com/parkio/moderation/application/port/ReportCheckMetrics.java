package com.parkio.moderation.application.port;

/** Counts the spot reports taken without parking-service's check, so a check that stays off is seen. */
public interface ReportCheckMetrics {

    void reportAcceptedUnchecked(SpotSubmitterCheck.FailureKind kind);
}
