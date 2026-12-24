package com.parkio.notification.domain;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;

/**
 * In-code TR/EN catalog for notification title/body, in the words the web and the
 * phone app show for the same message key: a push shows these, and so does an app
 * that cannot say a notice itself. A title has to fit one line of a phone (about
 * 40 characters). Clients can re-render from {@code messageKey} + variables stored
 * in notification metadata.
 */
public final class LocalizedNotificationCatalog {

    private LocalizedNotificationCatalog() {
    }

    /**
     * Renders title/body for a structured notification. {@code messageKey} selects
     * the template; {@code variables} supply placeholders (and locale-sensitive
     * labels such as direction/outcome are resolved here when needed).
     */
    public static NotificationTemplate.RenderedContent render(
            String messageKey, NotificationLocale locale, Map<String, String> variables) {
        Objects.requireNonNull(messageKey, "messageKey");
        NotificationLocale resolved = locale == null ? NotificationLocale.DEFAULT : locale;
        Map<String, String> vars = enrichVariables(messageKey, resolved, variables);
        Template template = templateFor(messageKey, resolved, vars);
        return new NotificationTemplate.RenderedContent(
                substitute(template.title(), vars),
                substitute(template.body(), vars));
    }

    /** Default messageKey derived from {@link NotificationType} when callers omit one. */
    public static String defaultMessageKey(NotificationType type) {
        return switch (type) {
            case LEVEL_UP -> "levelUp";
            case POINT_EARNED -> "pointEarned";
            case SMART_RETURN_PROMPT -> "smartReturnPrompt";
            case SMART_RETURN_AVAILABLE -> "smartReturnAvailable";
            case NEARBY_PARKING -> "nearbyParking";
            case WARNING, SYSTEM -> null;
        };
    }

    private static Map<String, String> enrichVariables(
            String messageKey, NotificationLocale locale, Map<String, String> variables) {
        Map<String, String> enriched = new LinkedHashMap<>();
        if (variables != null) {
            enriched.putAll(variables);
        }
        if ("trustChanged".equals(messageKey)) {
            String direction = enriched.get("direction");
            enriched.put("directionLabel", directionLabel(locale, direction));
        }
        if ("appealResolved".equals(messageKey)) {
            String outcome = enriched.get("outcome");
            enriched.put("outcomeLabel", outcomeLabel(locale, outcome));
        }
        return enriched;
    }

    private static String directionLabel(NotificationLocale locale, String direction) {
        boolean increased = "increased".equals(direction);
        if (locale == NotificationLocale.TR) {
            return increased ? "yükseldi" : "düştü";
        }
        return increased ? "increased" : "decreased";
    }

    private static String outcomeLabel(NotificationLocale locale, String outcome) {
        boolean accepted = "accepted".equals(outcome);
        if (locale == NotificationLocale.TR) {
            return accepted ? "kabul edildi" : "reddedildi";
        }
        return accepted ? "accepted" : "rejected";
    }

    /**
     * The AI gate rejects only a share still waiting to be published; a moderator can also take down a published
     * one, or reject one that had already ended, which the notice says (C5). The reason itself is a code the
     * clients translate on the owner's spots, where the link leads. After an automatic refusal nothing keeps the
     * owner from sharing the place again, but the same photo would be refused (PG-3).
     */
    private static Template spotRejectedTemplate(NotificationLocale locale, Map<String, String> variables) {
        boolean automatic = "AI".equals(variables.get("source"));
        if (locale == NotificationLocale.TR) {
            return new Template("Paylaşımınız reddedildi", automatic
                    ? "Paylaştığınız park yerinin fotoğrafı otomatik kontrolden geçmediği için park yeri yayınlanmadı."
                            + " Nedenini Yerlerim sayfasında görebilirsiniz."
                            + " Aynı yeri yeni bir fotoğrafla yeniden paylaşabilirsiniz."
                    : "Paylaştığınız park yeri bir moderatör tarafından reddedildi." + afterEnd(locale, variables)
                            + ("true".equals(variables.get("wasPublished")) ? reasonAndAppeal(locale)
                                    : " Nedenini Yerlerim sayfasında görebilirsiniz."));
        }
        return new Template("Your shared spot was rejected", automatic
                ? "The photo of the parking spot you shared did not pass the automatic check, so the spot was not"
                        + " published. You can see why in My spots."
                        + " You can share the same place again with a new photo."
                : "The parking spot you shared was rejected by a moderator." + afterEnd(locale, variables)
                        + ("true".equals(variables.get("wasPublished")) ? reasonAndAppeal(locale)
                                : " You can see why in My spots."));
    }

    /**
     * A moderator takes down a published share through a case, whose reason and appeal are on the owner's page of
     * reports (PG-11). A share refused in the review queue has no case of the owner's, so nothing to appeal.
     */
    private static String reasonAndAppeal(NotificationLocale locale) {
        return locale == NotificationLocale.TR
                ? " Gerekçesini Raporlarım sayfasında görebilir, karara oradan itiraz edebilirsiniz."
                : " You can see the reason in My reports and appeal the decision there.";
    }

    /** A moderator's rejection that reached the share after it had ended (C5): it did not take the share down. */
    private static String afterEnd(NotificationLocale locale, Map<String, String> variables) {
        if (!"true".equals(variables.get("appliedAfterEnd"))) {
            return "";
        }
        return locale == NotificationLocale.TR
                ? " Karar, paylaşımınız sona erdikten sonra uygulandı."
                : " The decision was applied after your share had ended.";
    }

    private static String trustLowered(NotificationLocale locale, Map<String, String> variables) {
        if (variables.get("newScore") == null) {
            return "";
        }
        return locale == NotificationLocale.TR
                ? " Güven puanınız {previousScore} değerinden {newScore} değerine düştü."
                : " Your trust score went down from {previousScore} to {newScore}.";
    }

    /**
     * A moderator's rejection that cost the owner points or trust names them (D-B8). Only a moderator's rejection
     * of a published share is charged, so the text is a moderator's.
     */
    private static Template spotRejectedPenaltyTemplate(NotificationLocale locale, Map<String, String> variables) {
        boolean tr = locale == NotificationLocale.TR;
        StringBuilder body = new StringBuilder(tr
                ? "Paylaştığınız park yeri bir moderatör tarafından reddedildi."
                : "The parking spot you shared was rejected by a moderator.");
        body.append(afterEnd(locale, variables));
        if (variables.get("points") != null) {
            body.append(tr ? " Bu nedenle {points} puan düşüldü."
                    : onePoint(variables) ? " {points} point was deducted for it."
                    : " {points} points were deducted for it.");
        }
        body.append(trustLowered(locale, variables));
        body.append(reasonAndAppeal(locale));
        return new Template(tr ? "Paylaşımınız reddedildi" : "Your shared spot was rejected", body.toString());
    }

    /** A moderator's decision about the account that took points or trust names what it took (D-B8). */
    private static Template moderationPenaltyTemplate(NotificationLocale locale, Map<String, String> variables) {
        boolean tr = locale == NotificationLocale.TR;
        StringBuilder body = new StringBuilder();
        if (variables.get("points") != null) {
            body.append(tr ? "{points} puan düşüldü."
                    : onePoint(variables) ? "{points} point was deducted." : "{points} points were deducted.");
        }
        body.append(trustLowered(locale, variables)).append(' ').append(seeDecision(locale));
        return new Template(tr ? "Moderasyon kararı" : "Moderation decision", body.toString().strip());
    }

    /**
     * My reports shows a suspension by its case. The admin panel's suspension names none when it comes from an older
     * image (C3), and then there is no decision to look up.
     */
    private static Template accountSuspendedTemplate(NotificationLocale locale, Map<String, String> variables) {
        boolean tr = locale == NotificationLocale.TR;
        return new Template(tr ? "Hesabınız askıya alındı" : "Your account was suspended",
                variables.get("caseId") != null ? seeDecision(locale)
                        : tr ? "Hesabınız moderasyon tarafından askıya alındı."
                        : "Your account has been suspended by moderation.");
    }

    private static String seeDecision(NotificationLocale locale) {
        return locale == NotificationLocale.TR
                ? "Kararı Raporlarım sayfasında görebilirsiniz."
                : "You can see the decision in My reports.";
    }

    /** English has a form of its own for one point, Turkish has not. */
    private static boolean onePoint(Map<String, String> variables) {
        return "1".equals(variables.get("points"));
    }

    /** An accepted appeal names what it gave back (D-B8). */
    private static Template appealAcceptedTemplate(NotificationLocale locale, Map<String, String> variables) {
        boolean tr = locale == NotificationLocale.TR;
        StringBuilder body = new StringBuilder(tr ? "İtirazınız kabul edildi." : "Your appeal was accepted.");
        if ("true".equals(variables.get("accountRestored"))) {
            body.append(tr ? " Hesabınız yeniden etkinleştirildi." : " Your account has been restored.");
        }
        body.append(givenBack(tr, variables));
        return new Template(tr ? "İtiraz güncellemesi" : "Appeal update", body.toString());
    }

    /**
     * An accepted appeal of a suspension that lifted nothing (C3 amendment "Appeal outcome", D-A5): the decision is
     * reversed, and a suspension decided after it stays in force.
     */
    private static Template appealAcceptedNotRestoredTemplate(NotificationLocale locale,
                                                              Map<String, String> variables) {
        boolean tr = locale == NotificationLocale.TR;
        StringBuilder body = new StringBuilder(tr
                ? "İtirazınız kabul edildi ve askıya alma kararı geri alındı."
                : "Your appeal was accepted and the suspension decision was reversed.");
        body.append(givenBack(tr, variables));
        body.append(tr
                ? " Hesabınız daha sonra verilmiş başka bir kararla askıya alındıysa, o karar geçerliliğini koruyor."
                : " If a later decision has suspended your account, that suspension stays in force.");
        return new Template(tr ? "İtiraz güncellemesi" : "Appeal update", body.toString());
    }

    /** The points and trust an accepted appeal gave back, once gamification-service has given them. */
    private static String givenBack(boolean tr, Map<String, String> variables) {
        StringBuilder sentences = new StringBuilder();
        if (variables.get("points") != null) {
            sentences.append(tr ? " {points} puanınız iade edildi."
                    : onePoint(variables) ? " {points} point was given back." : " {points} points were given back.");
        }
        if (variables.get("newScore") != null) {
            sentences.append(tr
                    ? " Güven puanınız {previousScore} değerinden {newScore} değerine yükseldi."
                    : " Your trust score went up from {previousScore} to {newScore}.");
        }
        return sentences.toString();
    }

    /** A claim of the owner's spot taken back (C6), and what the claim had earned the owner taken back too (C16). */
    private static Template spotClaimUndoneTemplate(NotificationLocale locale, Map<String, String> variables) {
        boolean tr = locale == NotificationLocale.TR;
        StringBuilder body = new StringBuilder(tr
                ? "Park yerinizi alan sürücü vazgeçti, park yeriniz yeniden listelendi."
                : "The driver who claimed your spot took the claim back, so your spot is listed again.");
        if (variables.get("points") != null) {
            body.append(tr
                    ? " Bu alım için kazandığınız {points} puan geri alındı."
                    : onePoint(variables) ? " The {points} point you earned for that claim was taken back."
                    : " The {points} points you earned for that claim were taken back.");
        }
        body.append(trustLowered(locale, variables));
        return new Template(tr ? "Park yeriniz yeniden listelendi" : "Your spot is listed again", body.toString());
    }

    /**
     * The share is live. The upload reward's points join the notice when gamification-service has paid them, so
     * the text is complete with and without them.
     */
    private static Template spotPublishedTemplate(NotificationLocale locale, Map<String, String> variables) {
        boolean rewarded = variables.get("points") != null;
        if (locale == NotificationLocale.TR) {
            return new Template("Paylaşımınız yayında", rewarded
                    ? "Paylaştığınız park yeri yayınlandı ve {points} puan kazandınız."
                    : "Paylaştığınız park yeri yayınlandı.");
        }
        return new Template("Your shared spot is live", rewarded
                ? "The parking spot you shared was published. Points earned: {points}."
                : "The parking spot you shared was published.");
    }

    private static Template trustChangedTemplate(NotificationLocale locale, Map<String, String> variables) {
        boolean increased = "increased".equals(variables.get("direction"));
        return locale == NotificationLocale.TR
                ? new Template(increased ? "Güven puanınız yükseldi" : "Güven puanınız düştü",
                        "Güven puanınız {previousScore} değerinden {newScore} değerine {directionLabel}.")
                : new Template(increased ? "Trust score up" : "Trust score down",
                        "Your trust score {directionLabel} from {previousScore} to {newScore}.");
    }

    private static Template templateFor(String messageKey, NotificationLocale locale, Map<String, String> variables) {
        return switch (messageKey) {
            case "levelUp" -> locale == NotificationLocale.TR
                    ? new Template("Seviye atladınız!", "Tebrikler — {level}. seviyeye ulaştınız.")
                    : new Template("Level up!", "Congratulations — you reached level {level}.");
            case "pointEarned" -> locale == NotificationLocale.TR
                    ? new Template("Puan kazandınız", "{points} puan kazandınız. Toplam: {totalPoints}.")
                    : new Template("You earned points", "Points earned: {points}. Total: {totalPoints}.");
            case "smartReturnPrompt" -> locale == NotificationLocale.TR
                    ? new Template(
                            "Bugün araç kullanacak mısınız?",
                            "Araçla çıkıyorsanız dönüş saatinizi seçin; o saatten kısa süre önce evinizin çevresine"
                                    + " bakalım.")
                    : new Template(
                            "Are you driving today?",
                            "If you are, choose when you will be back; we'll look around your home shortly before"
                                    + " that.");
            case "smartReturnAvailable" -> locale == NotificationLocale.TR
                    ? new Template(
                            "Park yeri müsait olabilir",
                            "Kayıtlı ev alanınızın yakınında şu an park yeri müsait olabilir.")
                    : new Template(
                            "Parking may be available",
                            "Parking near your saved home area may be available now.");
            case "pointsDeducted" -> locale == NotificationLocale.TR
                    ? new Template("Puanınız düştü", "{points} puan düşüldü. Nedeni puan geçmişinizde yazar.")
                    : new Template("You lost points", "Points deducted: {points}. Your point history shows why.");
            case "trustChanged" -> trustChangedTemplate(locale, variables);
            case "trustIncreased" -> locale == NotificationLocale.TR
                    ? new Template(
                            "Güven puanınız yükseldi",
                            "Güven puanınız {previousScore} değerinden {newScore} değerine yükseldi.")
                    : new Template(
                            "Trust score up",
                            "Your trust score increased from {previousScore} to {newScore}.");
            case "spotReviewFailed" -> locale == NotificationLocale.TR
                    ? new Template(
                            "Paylaşımınız incelenemedi",
                            "Paylaştığınız park yeri zamanında incelenemediği için yayınlanmadı."
                                    + " Dilerseniz yeniden paylaşabilirsiniz.")
                    : new Template(
                            "Your spot could not be reviewed",
                            "The parking spot you shared was not published because it could not be reviewed in time."
                                    + " You can share it again.");
            case "spotRejected" -> spotRejectedTemplate(locale, variables);
            case "spotRejectedPenalty" -> spotRejectedPenaltyTemplate(locale, variables);
            case "moderationPenalty" -> moderationPenaltyTemplate(locale, variables);
            case "appealAccepted" -> appealAcceptedTemplate(locale, variables);
            case "appealAcceptedNotRestored" -> appealAcceptedNotRestoredTemplate(locale, variables);
            case "spotClaimUndone" -> spotClaimUndoneTemplate(locale, variables);
            case "spotPublished" -> spotPublishedTemplate(locale, variables);
            case "spotRejectedIllegal" -> locale == NotificationLocale.TR
                    ? new Template(
                            "Uyarı",
                            "Park yeriniz yasal olmadığı veya riskli olduğu için reddedildi.")
                    : new Template(
                            "Heads up",
                            "Your parking spot was rejected as illegal or risky.");
            case "accountSuspended" -> accountSuspendedTemplate(locale, variables);
            case "spotRejectedByModerator" -> locale == NotificationLocale.TR
                    ? new Template("Uyarı", "Park yeriniz bir moderatör tarafından reddedildi.")
                    : new Template("Heads up", "Your parking spot was rejected by a moderator.");
            case "accountRestored" -> locale == NotificationLocale.TR
                    ? new Template("Hesabınız yeniden açık", "Hesabınız yeniden etkinleştirildi.")
                    : new Template("Your account is open again", "Your account has been restored.");
            case "appealResolved" -> locale == NotificationLocale.TR
                    ? new Template("İtiraz güncellemesi", "İtirazınız {outcomeLabel}.")
                    : new Template("Appeal update", "Your appeal was {outcomeLabel}.");
            case "moderationCaseResolved" -> locale == NotificationLocale.TR
                    ? new Template("Hesabınızla ilgili inceleme bitti", seeDecision(locale))
                    : new Template("The review of your account is over", seeDecision(locale));
            case "nearbyParking" -> locale == NotificationLocale.TR
                    ? new Template("Yakında park yeri", "Yakınınızda yeni bir park yeri paylaşıldı.")
                    : new Template("Nearby parking", "A new parking spot was shared near you.");
            case "parkingSessionReminder1" -> locale == NotificationLocale.TR
                    ? new Template(
                            "Aracınız hâlâ burada mı?",
                            "Park oturumunuz hâlâ aktif. Hâlâ park halinde misiniz?")
                    : new Template(
                            "Is your vehicle still parked here?",
                            "Your parking session is still active. Are you still parked?");
            case "parkingSessionReminder2" -> locale == NotificationLocale.TR
                    ? new Template(
                            "Park oturumu yarın sonlanacak",
                            "Onaylamazsanız park oturumunuz yarın otomatik olarak sonlandırılacak.")
                    : new Template(
                            "We'll end your parking session tomorrow",
                            "We'll automatically end your parking session tomorrow unless you confirm.");
            default -> locale == NotificationLocale.TR
                    ? new Template("Bildirim", "Yeni bir bildiriminiz var.")
                    : new Template("Notification", "You have a new notification.");
        };
    }

    private static String substitute(String template, Map<String, String> variables) {
        String result = template;
        for (Map.Entry<String, String> entry : variables.entrySet()) {
            if (entry.getValue() == null) {
                continue;
            }
            result = result.replace("{" + entry.getKey() + "}", entry.getValue());
        }
        return result;
    }

    private record Template(String title, String body) {
    }
}
