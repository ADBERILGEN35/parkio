package com.parkio.moderation.application.port;

import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import java.util.UUID;

/**
 * Asks parking-service, which owns the spots, whether a user submitted a spot (#808): a moderator
 * may not decide on a spot they submitted. Only the yes or no crosses the service boundary, never
 * the owner id.
 *
 * <p>Fails closed: when parking-service cannot answer, the adapter throws a
 * {@code ModerationException} with {@code PARKING_UNAVAILABLE} instead of guessing, so no decision
 * that needs the check is recorded without it.
 */
public interface SpotSubmitterCheck {

    /** parking-service's answer about one spot and one user. */
    enum Answer {
        SUBMITTED,
        NOT_SUBMITTED,
        /** parking-service does not know the spot: never created, or erased since. */
        UNKNOWN_SPOT
    }

    Answer check(UUID spotId, UUID userId);

    /** Why parking-service gave no answer; a fixed set, so it can tag a metric. */
    enum FailureKind {
        /** No connection, or no answer in time. */
        UNREACHABLE,
        /** A 5xx. */
        SERVER_ERROR,
        /** A 4xx other than a 404 with a code, such as a 401 from a wrong shared secret. */
        CLIENT_ERROR,
        /** A 404 without {@code SPOT_NOT_FOUND}, such as an image that predates the endpoint. */
        NOT_FOUND_WITHOUT_CODE,
        /** A 2xx whose body lacks the answer. */
        INVALID_ANSWER
    }

    /** {@code PARKING_UNAVAILABLE}, with why parking-service gave no answer. */
    final class Unavailable extends ModerationException {
        private final FailureKind kind;

        public Unavailable(FailureKind kind) {
            super(ModerationErrorCode.PARKING_UNAVAILABLE, "Could not check who submitted the spot. Please try again.");
            this.kind = kind;
        }

        public FailureKind kind() {
            return kind;
        }
    }

    /**
     * True when {@code userId} submitted {@code spotId}. False for any other user, and for a spot
     * parking-service does not know (never created, or erased since): nobody submitted it.
     */
    default boolean isSubmittedBy(UUID spotId, UUID userId) {
        return check(spotId, userId) == Answer.SUBMITTED;
    }
}
