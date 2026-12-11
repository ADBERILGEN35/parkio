package com.parkio.parking.fraud;

/** Feature aggregation version for deterministic idempotency. */
public final class FraudAggregationVersion {

    public static final String V1 = "fraud-aggregation-v1";

    /**
     * Owner decision D-C3 (PKTRUST-05): each spot counts once, by its latest outcome in the window;
     * a publication is no evidence and a lone FILLED report is neutral. What the fraud shadow job
     * writes from this release on; V1 rows stay readable.
     */
    public static final String V2 = "fraud-aggregation-v2";

    /** The aggregation the fraud shadow job writes now. */
    public static final String CURRENT = V2;

    /** Whether replay can read rows of this aggregation version (the engine is the same for all). */
    public static boolean isSupported(String version) {
        return V1.equals(version) || V2.equals(version);
    }

    private FraudAggregationVersion() {}
}
