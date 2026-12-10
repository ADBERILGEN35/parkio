package com.parkio.user.domain.exception;

import java.util.Objects;

/**
 * A request field that breaks a domain rule which needs the stored state to decide (bean validation cannot see
 * it). Answered like a bean-validation failure: 400 {@code VALIDATION_FAILED} with a field error naming it.
 */
public class InvalidFieldException extends IllegalArgumentException {

    private final String field;

    public InvalidFieldException(String field, String message) {
        super(message);
        this.field = Objects.requireNonNull(field, "field");
    }

    public String field() {
        return field;
    }
}
