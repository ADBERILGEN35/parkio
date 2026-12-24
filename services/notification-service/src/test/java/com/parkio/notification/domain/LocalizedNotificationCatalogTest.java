package com.parkio.notification.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;

class LocalizedNotificationCatalogTest {

    /** What a phone shows of a push title on one line, about. */
    private static final int TITLE_AT_MOST = 40;

    /**
     * The words the web and the phone app show for the same notice. A push shows the server's, and so does an app
     * that does not know a message key, so a notice reads the same wherever it is seen. The first column names the
     * web's words ({@code notifications.content} of its {@code parking.json}): whoever changes them changes these.
     */
    static List<Arguments> noticesInTheWordsOfTheApps() {
        return List.of(
                Arguments.of("system.moderationCaseResolved", "moderationCaseResolved", Map.of(),
                        "Hesabınızla ilgili inceleme bitti", "Kararı Raporlarım sayfasında görebilirsiniz.",
                        "The review of your account is over", "You can see the decision in My reports."),
                Arguments.of("warnings.accountSuspended, system.moderationCaseResolved", "accountSuspended",
                        Map.of("caseId", "0b8f6c3a-0000-4000-8000-000000000009"),
                        "Hesabınız askıya alındı", "Kararı Raporlarım sayfasında görebilirsiniz.",
                        "Your account was suspended", "You can see the decision in My reports."),
                Arguments.of("system.accountRestored", "accountRestored", Map.of(),
                        "Hesabınız yeniden açık", "Hesabınız yeniden etkinleştirildi.",
                        "Your account is open again", "Your account has been restored."),
                Arguments.of("warnings.pointsDeducted", "pointsDeducted", Map.of("points", "10"),
                        "Puanınız düştü", "10 puan düşüldü. Nedeni puan geçmişinizde yazar.",
                        "You lost points", "Points deducted: 10. Your point history shows why."),
                Arguments.of("warnings.trustChanged", "trustChanged",
                        Map.of("previousScore", "100", "newScore", "85", "direction", "decreased"),
                        "Güven puanınız düştü", "Güven puanınız 100 değerinden 85 değerine düştü.",
                        "Trust score down", "Your trust score decreased from 100 to 85."),
                Arguments.of("trustIncreased.title, warnings.trustChanged.body", "trustChanged",
                        Map.of("previousScore", "85", "newScore", "90", "direction", "increased"),
                        "Güven puanınız yükseldi", "Güven puanınız 85 değerinden 90 değerine yükseldi.",
                        "Trust score up", "Your trust score increased from 85 to 90."),
                Arguments.of("warnings.moderationPenalty, system.moderationCaseResolved", "moderationPenalty",
                        Map.of("points", "25"),
                        "Moderasyon kararı", "25 puan düşüldü. Kararı Raporlarım sayfasında görebilirsiniz.",
                        "Moderation decision", "25 points were deducted. You can see the decision in My reports."),
                Arguments.of("pointEarned", "pointEarned", Map.of("points", "15", "totalPoints", "120"),
                        "Puan kazandınız", "15 puan kazandınız. Toplam: 120.",
                        "You earned points", "Points earned: 15. Total: 120."),
                Arguments.of("smartReturnPrompt", "smartReturnPrompt", Map.of(),
                        "Bugün araç kullanacak mısınız?",
                        "Araçla çıkıyorsanız dönüş saatinizi seçin; o saatten kısa süre önce evinizin çevresine"
                                + " bakalım.",
                        "Are you driving today?",
                        "If you are, choose when you will be back; we'll look around your home shortly before that."));
    }

    @ParameterizedTest(name = "{1}: {0}")
    @MethodSource("noticesInTheWordsOfTheApps")
    void aNoticeReadsAsInTheApps(String wordsOfTheWeb, String messageKey, Map<String, String> variables,
                                 String trTitle, String trBody, String enTitle, String enBody) {
        NotificationTemplate.RenderedContent tr =
                LocalizedNotificationCatalog.render(messageKey, NotificationLocale.TR, variables);
        NotificationTemplate.RenderedContent en =
                LocalizedNotificationCatalog.render(messageKey, NotificationLocale.EN, variables);

        assertThat(List.of(tr.title(), tr.body(), en.title(), en.body()))
                .containsExactly(trTitle, trBody, enTitle, enBody);
    }

    /** My reports shows a suspension by its case, so without one the notice does not send the user there. */
    @Test
    void aSuspensionWithoutACaseDoesNotPointToADecision() {
        NotificationTemplate.RenderedContent tr =
                LocalizedNotificationCatalog.render("accountSuspended", NotificationLocale.TR, Map.of());
        NotificationTemplate.RenderedContent en =
                LocalizedNotificationCatalog.render("accountSuspended", NotificationLocale.EN, Map.of());

        assertThat(List.of(tr.title(), tr.body(), en.title(), en.body())).containsExactly(
                "Hesabınız askıya alındı", "Hesabınız moderasyon tarafından askıya alındı.",
                "Your account was suspended", "Your account has been suspended by moderation.");
    }

    @Test
    void englishCountsOnePointInTheSingular() {
        Map<String, String> onePoint = Map.of("points", "1");

        assertThat(LocalizedNotificationCatalog.render("spotRejectedPenalty", NotificationLocale.EN, onePoint).body())
                .contains(" 1 point was deducted for it. ");
        assertThat(LocalizedNotificationCatalog.render("moderationPenalty", NotificationLocale.EN, onePoint).body())
                .startsWith("1 point was deducted. ");
        assertThat(LocalizedNotificationCatalog.render("appealAccepted", NotificationLocale.EN, onePoint).body())
                .endsWith(" 1 point was given back.");
        assertThat(LocalizedNotificationCatalog.render("spotClaimUndone", NotificationLocale.EN, onePoint).body())
                .endsWith(" The 1 point you earned for that claim was taken back.");
    }

    @ParameterizedTest
    @ValueSource(strings = {"levelUp", "pointEarned", "pointsDeducted", "trustChanged", "trustIncreased",
            "smartReturnPrompt", "smartReturnAvailable", "nearbyParking", "spotPublished", "spotReviewFailed",
            "spotRejected", "spotRejectedPenalty", "spotRejectedIllegal", "spotRejectedByModerator",
            "spotClaimUndone", "moderationPenalty", "moderationCaseResolved", "accountSuspended", "accountRestored",
            "appealResolved", "appealAccepted", "appealAcceptedNotRestored", "parkingSessionReminder1",
            "parkingSessionReminder2"})
    void aTitleFitsOneLineOfAPhone(String messageKey) {
        for (NotificationLocale locale : NotificationLocale.values()) {
            String title = LocalizedNotificationCatalog.render(messageKey, locale, Map.of()).title();

            assertThat(title).as("%s has words of its own", messageKey)
                    .isNotEqualTo(LocalizedNotificationCatalog.render("unknown", locale, Map.of()).title());
            assertThat(title).as("%s in %s", messageKey, locale).hasSizeLessThanOrEqualTo(TITLE_AT_MOST);
        }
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

        assertThat(LocalizedNotificationCatalog.render("moderationPenalty", NotificationLocale.TR, penalty).body())
                .isEqualTo("10 puan düşüldü. Güven puanınız 80 değerinden 70 değerine düştü."
                        + " Kararı Raporlarım sayfasında görebilirsiniz.");
        assertThat(LocalizedNotificationCatalog.render("moderationPenalty", NotificationLocale.EN,
                Map.of("previousScore", "60", "newScore", "45")).body())
                .isEqualTo("Your trust score went down from 60 to 45. You can see the decision in My reports.");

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
