package com.parkio.gateway.application.waitlist;

/**
 * Raised when a waitlist row was (or remains) durably stored but outbound email failed.
 * Clients may retry; the pending record is not rolled back.
 */
public class WaitlistEmailDeliveryException extends RuntimeException {

    /** What the failure says about the mail. */
    public enum Outcome {
        /** No clear answer, such as a time-out: it may have gone out. */
        UNCLEAR,
        /** It did not go out, and no other mail would just now. */
        PROVIDER_AWAY,
        /** It did not go out, because the provider does not accept this very mail, for example its address. */
        NOT_ACCEPTED,
        /** It did not go out, for another reason. */
        FAILED
    }

    private final Outcome outcome;

    public WaitlistEmailDeliveryException(String message, Throwable cause, Outcome outcome) {
        super(message, cause);
        this.outcome = outcome;
    }

    public WaitlistEmailDeliveryException(String message, Throwable cause, int providerStatus) {
        this(message, cause, outcomeOf(providerStatus));
    }

    public Outcome outcome() {
        return outcome;
    }

    private static Outcome outcomeOf(int providerStatus) {
        return switch (providerStatus) {
            case 400, 422 -> Outcome.NOT_ACCEPTED;
            // It is down, or it has had enough mails for now.
            case 429, 503 -> Outcome.PROVIDER_AWAY;
            // A proxy in front of the provider answers these, so the mail may have gone out all the same, as after a
            // time-out (auth-service has the same rule).
            case 502, 504, 524 -> Outcome.UNCLEAR;
            default -> Outcome.FAILED;
        };
    }
}
