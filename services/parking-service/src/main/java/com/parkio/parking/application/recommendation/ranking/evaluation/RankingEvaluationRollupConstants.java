package com.parkio.parking.application.recommendation.ranking.evaluation;

/** Schema / exposure constants for WP-SPA-14D long-horizon rollups. */
public final class RankingEvaluationRollupConstants {

    /**
     * V2: an outcome is counted in the hour it arrived, with the traffic class of its evaluation. V1
     * counted it in the hour of its evaluation, which lost every outcome that arrived after that hour
     * was closed, and wrote every row as UNKNOWN evidence.
     */
    public static final String EVALUATION_SCHEMA_VERSION = "PARKING_EVALUATION_ROLLUP_V2";
    public static final String EXPOSURE_POLICY = "DETERMINISTIC_ONLY";
    public static final String EVIDENCE_UNKNOWN = RankingEvaluationTrafficClass.UNKNOWN.name();
    public static final String EVIDENCE_ORGANIC = RankingEvaluationTrafficClass.ORGANIC.name();
    public static final String EVIDENCE_CONTROLLED_QA = RankingEvaluationTrafficClass.CONTROLLED_QA.name();
    public static final String SHADOW_VERSION_NONE = "NONE";
    public static final String OUTCOME_NONE = "NONE";
    /** Reporting/export small-cell threshold (internal DB retains exact counts). */
    public static final int MIN_REPORT_CELL_COUNT = 5;

    private RankingEvaluationRollupConstants() {}
}
