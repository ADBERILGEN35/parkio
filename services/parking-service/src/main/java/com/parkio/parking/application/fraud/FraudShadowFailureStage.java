package com.parkio.parking.application.fraud;

/** Failure stage for fraud shadow processing. */
public enum FraudShadowFailureStage {
    EVIDENCE_MAPPING_FAILURE,
    AGGREGATION_FAILURE,
    POLICY_VERSION_UNSUPPORTED,
    LEDGER_APPEND_FAILURE,
    OBSERVABILITY_FAILURE,
    /** The claimed outcome could not be read by this build (PKDB-12). */
    OUTCOME_READ_FAILURE
}
