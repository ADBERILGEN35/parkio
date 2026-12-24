package com.parkio.parking.domain.exception;

import java.time.Duration;
import java.util.Objects;

/** The account has claimed as many spots as it may for now; says how long until it may claim again. */
public class ClaimLimitReachedException extends ParkingException {

    private final Duration retryAfter;

    public ClaimLimitReachedException(String message, Duration retryAfter) {
        super(ParkingErrorCode.CLAIM_LIMIT_REACHED, message);
        this.retryAfter = Objects.requireNonNull(retryAfter, "retryAfter");
    }

    public Duration retryAfter() {
        return retryAfter;
    }
}
