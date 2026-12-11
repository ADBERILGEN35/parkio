package com.parkio.notification.application;

import com.parkio.notification.domain.NotificationType;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * What the one notice of a decision says (D-B8), composed from the facts its events have brought so far: the
 * decision itself and the points and trust it cost or gave back. The facts stay in the notice's metadata, so the
 * decision's next event adds to them; the message key, the type and the link follow from them, so the notice reads
 * the same whichever event came first.
 */
enum DecisionNotice {

    /**
     * A rejection of the owner's share. A moderator's rejection of a published share costs points and trust; once
     * they are known the notice is a warning that names them. A rejection that cost nothing names nothing (C17).
     */
    SPOT_REJECTION {
        @Override
        Content compose(Map<String, String> facts) {
            boolean penalised = costsSomething(facts);
            return new Content(penalised ? NotificationType.WARNING : NotificationType.SYSTEM,
                    withKey(facts, penalised ? "spotRejectedPenalty" : "spotRejected"),
                    Map.of("deeplink", "/my-spots"));
        }
    },

    /**
     * A moderator's decision on a case about the account. A suspension or a restoration is told as such; a penalty
     * names the points or trust it took once gamification-service has taken them.
     */
    ACCOUNT_DECISION {
        @Override
        Content compose(Map<String, String> facts) {
            String action = facts.get("action");
            if ("SUSPEND_USER".equals(action)) {
                return new Content(NotificationType.WARNING, withKey(facts, "accountSuspended"),
                        Map.of("deeplink", "/reports"));
            }
            if ("RESTORE_USER".equals(action)) {
                return new Content(NotificationType.SYSTEM, withKey(facts, "accountRestored"),
                        Map.of("deeplink", "/profile"));
            }
            boolean penalised = costsSomething(facts);
            return new Content(penalised ? NotificationType.WARNING : NotificationType.SYSTEM,
                    withKey(facts, penalised ? "moderationPenalty" : "moderationCaseResolved"),
                    Map.of("deeplink", "/reports"));
        }
    },

    /**
     * An appeal's outcome. An accepted appeal names what it gave back once that is known. Whether it restored the
     * account is moderation-service's {@code AppealResolved} to say ({@link #ACCOUNT_RESTORED}, C3 amendment
     * "Appeal outcome"); without that field, from an older image, a reversed suspension restored it, as before. An
     * accepted appeal of a suspension that lifted nothing (D-A5: a newer suspension stands) says so.
     */
    APPEAL {
        @Override
        Content compose(Map<String, String> facts) {
            boolean accepted = !"rejected".equals(facts.get("outcome"));
            String told = facts.get(ACCOUNT_RESTORED);
            boolean suspensionReversed = "true".equals(facts.get(SUSPENSION_REVERSED));
            boolean restored = accepted && ("true".equals(told)
                    || (told == null && "true".equals(facts.get(RESTORED_IF_SUSPENSION)) && suspensionReversed));
            boolean liftedNothing = accepted && suspensionReversed && "false".equals(told);
            boolean gaveBack = accepted && (costsSomething(facts) || restored);
            Map<String, String> variables = withKey(facts,
                    liftedNothing ? "appealAcceptedNotRestored" : gaveBack ? "appealAccepted" : "appealResolved");
            if (restored) {
                variables.put(ACCOUNT_RESTORED, "true");
            }
            variables.put("outcome", accepted ? "accepted" : "rejected");
            return new Content(NotificationType.SYSTEM, variables, Map.of("deeplink", "/reports"));
        }
    },

    /** A claim of the owner's spot that the claimer took back: the spot is listed again, its reward taken back. */
    CLAIM_UNDONE {
        @Override
        Content compose(Map<String, String> facts) {
            String parkingSpotId = facts.get("parkingSpotId");
            return new Content(NotificationType.SYSTEM, withKey(facts, "spotClaimUndone"),
                    Map.of("deeplink", parkingSpotId == null ? "/my-spots" : "/spots/" + parkingSpotId));
        }
    };

    /**
     * Whether the appeal restored the account, as moderation-service's {@code AppealResolved} says it; a notice
     * whose value is {@code "true"} counts for the account's status (D-B8).
     */
    static final String ACCOUNT_RESTORED = "accountRestored";

    /** The appeal reversed a suspension ({@code ModerationDecisionReversed} with {@code SUSPEND_USER}). */
    static final String SUSPENSION_REVERSED = "suspensionReversed";

    /** An older moderation-service image's {@code AppealResolved}, which does not say: a reversed suspension did. */
    static final String RESTORED_IF_SUSPENSION = "restoredIfSuspensionReversed";

    abstract Content compose(Map<String, String> facts);

    /** Whether the points or trust the decision moved are known. */
    private static boolean costsSomething(Map<String, String> facts) {
        return facts.containsKey("points") || facts.containsKey("newScore");
    }

    private static Map<String, String> withKey(Map<String, String> facts, String messageKey) {
        Map<String, String> variables = new LinkedHashMap<>(facts);
        variables.put("messageKey", messageKey);
        return variables;
    }

    /** The notice's type, its variables (its facts and message key) and its link. */
    record Content(NotificationType type, Map<String, String> variables, Map<String, String> metadata) {
    }
}
