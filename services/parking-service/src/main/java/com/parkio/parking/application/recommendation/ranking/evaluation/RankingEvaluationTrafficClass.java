package com.parkio.parking.application.recommendation.ranking.evaluation;

/**
 * Who caused an evaluation, decided when it is minted and stored with it. Rollups report it as their
 * evidence source, and only {@link #ORGANIC} evidence counts towards the evidence gate.
 */
public enum RankingEvaluationTrafficClass {
    /** Not stated by the operator. Never counted as organic. */
    UNKNOWN,
    /** Real drivers using the product. */
    ORGANIC,
    /** Test accounts and staged journeys. */
    CONTROLLED_QA
}
