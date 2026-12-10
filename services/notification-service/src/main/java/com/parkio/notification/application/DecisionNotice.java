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

    /** An appeal's outcome. An accepted appeal names what it gave back once that is known. */
    APPEAL {
        @Override
        Content compose(Map<String, String> facts) {
            boolean accepted = !"rejected".equals(facts.get("outcome"));
            boolean gaveBack = accepted && (costsSomething(facts) || facts.containsKey("accountRestored"));
            Map<String, String> variables = withKey(facts, gaveBack ? "appealAccepted" : "appealResolved");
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
