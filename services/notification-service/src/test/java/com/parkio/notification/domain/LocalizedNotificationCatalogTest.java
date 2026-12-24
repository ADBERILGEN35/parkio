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

    /** D-B8: a decision's notice names what it moved once that is known, in both languages. */
    @Test
    void decisionNoticesNameWhatTheDecisionMoved() {
        Map<String, String> penalty = Map.of("points", "10", "previousScore", "80", "newScore", "70",
                "appliedAfterEnd", "true");
        assertThat(LocalizedNotificationCatalog.render("spotRejectedPenalty", NotificationLocale.TR, penalty).body())
                .isEqualTo("Paylaştığınız park yeri bir moderatör tarafından reddedildi. Karar, paylaşımınız sona"
                        + " erdikten sonra uygulandı. Bu nedenle 10 puan düşüldü. Güven puanınız 80 değerinden 70"
                        + " değerine düştü. Gerekçesini Raporlarım sayfasında görebilir, karara oradan itiraz"
                        + " edebilirsiniz.");
        assertThat(LocalizedNotificationCatalog.render("spotRejectedPenalty", NotificationLocale.EN, penalty).body())
                .isEqualTo("The parking spot you shared was rejected by a moderator. The decision was applied after"
                        + " your share had ended. 10 points were deducted for it. Your trust score went down from 80"
                        + " to 70. You can see the reason in My reports and appeal the decision there.");

        NotificationTemplate.RenderedContent account = LocalizedNotificationCatalog.render("moderationPenalty",
                NotificationLocale.EN, Map.of("points", "25"));
        assertThat(account.title()).isEqualTo("Moderation decision");
        assertThat(account.body()).isEqualTo("A moderation case about your account was resolved."
                + " 25 points were deducted.");

        Map<String, String> givenBack = Map.of("accountRestored", "true", "points", "25", "previousScore", "70",
                "newScore", "80");
        assertThat(LocalizedNotificationCatalog.render("appealAccepted", NotificationLocale.TR, givenBack).body())
                .isEqualTo("İtirazınız kabul edildi. Hesabınız yeniden etkinleştirildi. 25 puanınız iade edildi."
                        + " Güven puanınız 70 değerinden 80 değerine yükseldi.");
        assertThat(LocalizedNotificationCatalog.render("appealAccepted", NotificationLocale.EN, givenBack).body())
                .isEqualTo("Your appeal was accepted. Your account has been restored. 25 points were given back."
                        + " Your trust score went up from 70 to 80.");

        // C3 amendment ("Appeal outcome"): an accepted appeal that lifted no suspension (D-A5).
        NotificationTemplate.RenderedContent liftedNothing = LocalizedNotificationCatalog.render(
                "appealAcceptedNotRestored", NotificationLocale.TR, Map.of("outcome", "accepted"));
        assertThat(liftedNothing.title()).isEqualTo("İtiraz güncellemesi");
        assertThat(liftedNothing.body()).isEqualTo("İtirazınız kabul edildi ve askıya alma kararı geri alındı."
                + " Hesabınız daha sonra verilmiş başka bir kararla askıya alındıysa, o karar geçerliliğini koruyor.");
        assertThat(LocalizedNotificationCatalog.render("appealAcceptedNotRestored", NotificationLocale.EN,
                Map.of("outcome", "accepted")).body())
                .isEqualTo("Your appeal was accepted and the suspension decision was reversed. If a later decision"
                        + " has suspended your account, that suspension stays in force.");

        NotificationTemplate.RenderedContent undone = LocalizedNotificationCatalog.render("spotClaimUndone",
                NotificationLocale.EN, Map.of("points", "10"));
        assertThat(undone.title()).isEqualTo("Your spot is listed again");
        assertThat(undone.body()).isEqualTo("The driver who claimed your spot took the claim back, so your spot is"
                + " listed again. The 10 points you earned for that claim were taken back.");
        assertThat(LocalizedNotificationCatalog.render("spotClaimUndone", NotificationLocale.TR, Map.of()).body())
                .isEqualTo("Park yerinizi alan sürücü vazgeçti, park yeriniz yeniden listelendi.");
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

    /**
     * The owner's rejection notice names the kind of decider; the reason is shown on the owner's spots. After an
     * automatic refusal nothing keeps the owner from sharing the place again (PG-3).
     */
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
                + " park yeri yayınlanmadı. Nedenini Yerlerim sayfasında görebilirsiniz."
                + " Aynı yeri yeni bir fotoğrafla yeniden paylaşabilirsiniz.");
        assertThat(trModerator.body()).isEqualTo("Paylaştığınız park yeri bir moderatör tarafından reddedildi."
                + " Nedenini Yerlerim sayfasında görebilirsiniz.");
        assertThat(enAi.title()).isEqualTo("Your shared spot was rejected").isEqualTo(enModerator.title());
        assertThat(enAi.body()).isEqualTo("The photo of the parking spot you shared did not pass the automatic check,"
                + " so the spot was not published. You can see why in My spots."
                + " You can share the same place again with a new photo.");
        assertThat(enModerator.body())
                .isEqualTo("The parking spot you shared was rejected by a moderator. You can see why in My spots.");
    }

    /** Only the removal of a published share can be appealed, on the page that shows the moderator's reason (PG-11). */
    @Test
    void theRemovalOfAPublishedSpotSaysWhereTheReasonAndTheAppealAre() {
        Map<String, String> removed = Map.of("source", "MODERATOR", "reasonCode", "MANUAL_MODERATOR_REJECTION",
                "wasPublished", "true");

        assertThat(LocalizedNotificationCatalog.render("spotRejected", NotificationLocale.TR, removed).body())
                .isEqualTo("Paylaştığınız park yeri bir moderatör tarafından reddedildi."
                        + " Gerekçesini Raporlarım sayfasında görebilir, karara oradan itiraz edebilirsiniz.");
        assertThat(LocalizedNotificationCatalog.render("spotRejected", NotificationLocale.EN, removed).body())
                .isEqualTo("The parking spot you shared was rejected by a moderator."
                        + " You can see the reason in My reports and appeal the decision there.");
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
