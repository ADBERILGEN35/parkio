package com.parkio.parking.application.recommendation.ranking.evaluation;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.Locale;
import org.junit.jupiter.api.Test;

class RankingEvaluationPlatformTest {

    @Test
    void parsesClientPlatformsUnderATurkishDefaultLocale() {
        Locale previous = Locale.getDefault();
        Locale.setDefault(Locale.forLanguageTag("tr-TR"));
        try {
            assertEquals(RankingEvaluationPlatform.MOBILE_V2, RankingEvaluationPlatform.parse("mobile-v2"));
            assertEquals(RankingEvaluationPlatform.WEB, RankingEvaluationPlatform.parse("web"));
        } finally {
            Locale.setDefault(previous);
        }
    }
}
