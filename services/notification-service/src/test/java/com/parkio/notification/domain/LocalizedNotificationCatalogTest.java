package com.parkio.notification.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;

class LocalizedNotificationCatalogTest {

    @Test
    void pointEarnedRendersTrAndEnFromSameVariables() {
        Map<String, String> variables = Map.of(
                "points", "15",
                "totalPoints", "120");

        NotificationTemplate.RenderedContent tr =
                LocalizedNotificationCatalog.render("pointEarned", NotificationLocale.TR, variables);
        NotificationTemplate.RenderedContent en =
                LocalizedNotificationCatalog.render("pointEarned", NotificationLocale.EN, variables);

        assertThat(tr.title()).isEqualTo("Puan kazandınız");
        assertThat(tr.body()).isEqualTo("15 puan kazandınız. Toplam: 120.");

        assertThat(en.title()).isEqualTo("You earned points");
        assertThat(en.body()).isEqualTo("You earned 15 points. Total: 120.");
    }

    @Test
    void trustChangedRendersTrAndEnWithLocalizedDirectionLabels() {
        Map<String, String> variables = Map.of(
                "previousScore", "100",
                "newScore", "85",
                "direction", "decreased");

        NotificationTemplate.RenderedContent tr =
                LocalizedNotificationCatalog.render("trustChanged", NotificationLocale.TR, variables);
        NotificationTemplate.RenderedContent en =
                LocalizedNotificationCatalog.render("trustChanged", NotificationLocale.EN, variables);

        assertThat(tr.title()).isEqualTo("Dikkat");
        assertThat(tr.body()).isEqualTo("Güven puanınız 100 değerinden 85 değerine düştü.");

        assertThat(en.title()).isEqualTo("Heads up");
        assertThat(en.body()).isEqualTo("Your trust score decreased from 100 to 85.");
    }

    @Test
    void levelUpRendersTrAndEn() {
        Map<String, String> variables = Map.of("level", "4");

        NotificationTemplate.RenderedContent tr =
                LocalizedNotificationCatalog.render("levelUp", NotificationLocale.TR, variables);
        NotificationTemplate.RenderedContent en =
                LocalizedNotificationCatalog.render("levelUp", NotificationLocale.EN, variables);

        assertThat(tr.body()).isEqualTo("Tebrikler — 4. seviyeye ulaştınız.");
        assertThat(en.body()).isEqualTo("Congratulations — you reached level 4.");
    }

    /** The owner's rejection notice names the kind of decider; the reason is shown on the owner's spots. */
    @Test
    void spotRejectedRendersTrAndEnPerSource() {
        Map<String, String> ai = Map.of("source", "AI", "reasonCode", "IMAGE_TOO_DARK");
        Map<String, String> moderator = Map.of("source", "MODERATOR", "reasonCode", "MANUAL_MODERATOR_REJECTION");

        NotificationTemplate.RenderedContent trAi =
                LocalizedNotificationCatalog.render("spotRejected", NotificationLocale.TR, ai);
        NotificationTemplate.RenderedContent trModerator =
                LocalizedNotificationCatalog.render("spotRejected", NotificationLocale.TR, moderator);
        NotificationTemplate.RenderedContent enAi =
                LocalizedNotificationCatalog.render("spotRejected", NotificationLocale.EN, ai);
        NotificationTemplate.RenderedContent enModerator =
                LocalizedNotificationCatalog.render("spotRejected", NotificationLocale.EN, moderator);

        assertThat(trAi.title()).isEqualTo("Paylaşımınız reddedildi").isEqualTo(trModerator.title());
        assertThat(trAi.body()).isEqualTo("Paylaştığınız park yerinin fotoğrafı otomatik kontrolden geçmediği için"
                + " park yeri yayınlanmadı. Nedenini Yerlerim sayfasında görebilirsiniz.");
        assertThat(trModerator.body()).isEqualTo("Paylaştığınız park yeri bir moderatör tarafından reddedildi."
                + " Nedenini Yerlerim sayfasında görebilirsiniz.");
        assertThat(enAi.title()).isEqualTo("Your shared spot was rejected").isEqualTo(enModerator.title());
        assertThat(enAi.body()).isEqualTo("The photo of the parking spot you shared did not pass the automatic check,"
                + " so the spot was not published. You can see why in My spots.");
        assertThat(enModerator.body())
                .isEqualTo("The parking spot you shared was rejected by a moderator. You can see why in My spots.");
    }

    /** The publication notice is complete before the upload reward arrives and names the points once it has. */
    @Test
    void spotPublishedRendersTrAndEnWithAndWithoutTheReward() {
        Map<String, String> published = Map.of("parkingSpotId", "0aaa9b72-a22e-403c-984c-e5bc51a68d80");
        Map<String, String> rewarded = Map.of("parkingSpotId", "0aaa9b72-a22e-403c-984c-e5bc51a68d80",
                "points", "5", "totalPoints", "45");

        NotificationTemplate.RenderedContent tr =
                LocalizedNotificationCatalog.render("spotPublished", NotificationLocale.TR, published);
        NotificationTemplate.RenderedContent trRewarded =
                LocalizedNotificationCatalog.render("spotPublished", NotificationLocale.TR, rewarded);
        NotificationTemplate.RenderedContent en =
                LocalizedNotificationCatalog.render("spotPublished", NotificationLocale.EN, published);
        NotificationTemplate.RenderedContent enRewarded =
                LocalizedNotificationCatalog.render("spotPublished", NotificationLocale.EN, rewarded);

        assertThat(tr.title()).isEqualTo("Paylaşımınız yayında").isEqualTo(trRewarded.title());
        assertThat(tr.body()).isEqualTo("Paylaştığınız park yeri yayınlandı.");
        assertThat(trRewarded.body()).isEqualTo("Paylaştığınız park yeri yayınlandı ve 5 puan kazandınız.");
        assertThat(en.title()).isEqualTo("Your shared spot is live").isEqualTo(enRewarded.title());
        assertThat(en.body()).isEqualTo("The parking spot you shared was published.");
        assertThat(enRewarded.body()).isEqualTo("The parking spot you shared was published. Points earned: 5.");
    }
}
