package com.parkio.user.domain;

import com.parkio.user.domain.exception.InvalidFieldException;

/**
 * Character rules for free text a user sends. PostgreSQL cannot store U+0000 in a text column: a value carrying
 * it is refused here with a field error instead of failing the statement with a 500.
 */
public final class TextRules {

    private TextRules() {
    }

    /** Whether {@code value} holds a control character (Unicode category Cc, U+0000 included). */
    public static boolean containsControlCharacter(String value) {
        return value != null && value.chars().anyMatch(c -> Character.getType(c) == Character.CONTROL);
    }

    /** Returns {@code value}, or refuses it with a field error when it holds U+0000. */
    public static String requireNoNul(String value, String field) {
        if (value != null && value.indexOf('\u0000') >= 0) {
            throw new InvalidFieldException(field, field + " must not contain the character U+0000");
        }
        return value;
    }
}
