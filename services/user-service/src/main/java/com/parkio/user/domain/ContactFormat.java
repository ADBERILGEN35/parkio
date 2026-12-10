package com.parkio.user.domain;

import com.parkio.user.domain.exception.InvalidFieldException;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * The phone and plate rule shared with the web and mobile clients (packages/validation). "Whitespace" is the
 * Unicode White_Space property, removed wherever it stands; nothing else is removed, so a control or format
 * character makes the value invalid. Upper-casing is locale-free, so the dotted and dotless i of a Turkish device
 * or server come out the same everywhere.
 */
public final class ContactFormat {

    private static final Pattern PHONE_SEPARATORS = Pattern.compile("[\\p{IsWhite_Space}\\-.()]");
    private static final Pattern PLATE_SEPARATORS = Pattern.compile("[\\p{IsWhite_Space}\\-.]");
    private static final Pattern EDGE_WHITE_SPACE = Pattern.compile("^\\p{IsWhite_Space}+|\\p{IsWhite_Space}+$");
    /** An optional leading {@code +} and 8 to 15 ASCII digits. */
    private static final Pattern PHONE_NUMBER = Pattern.compile("\\+?[0-9]{8,15}");
    /** 2 to 10 Unicode letters or decimal digits, so foreign plates pass and markup does not. */
    private static final Pattern PLATE = Pattern.compile("[\\p{L}\\p{Nd}]{2,10}");

    private ContactFormat() {
    }

    /** The form a phone number is stored in; empty means "no phone". */
    public static String normalizePhoneNumber(String phoneNumber) {
        return PHONE_SEPARATORS.matcher(phoneNumber).replaceAll("");
    }

    /** The form a plate is stored in; empty means "no plate". */
    public static String normalizePlate(String plate) {
        return PLATE_SEPARATORS.matcher(plate.toUpperCase(Locale.ROOT)).replaceAll("");
    }

    public static boolean isValidPhoneNumber(String phoneNumber) {
        String normalized = normalizePhoneNumber(phoneNumber);
        return normalized.isEmpty() || PHONE_NUMBER.matcher(normalized).matches();
    }

    public static boolean isValidPlate(String plate) {
        String normalized = normalizePlate(plate);
        return normalized.isEmpty() || PLATE.matcher(normalized).matches();
    }

    /**
     * The phone number to store for a submitted one: the stored value unchanged when the submission equals it (a
     * value saved before the rule must not block saving the other fields), otherwise the normalised submission,
     * {@code null} when empty.
     *
     * @throws InvalidFieldException naming {@code phoneNumber} when a changed value breaks the rule
     */
    public static String acceptPhoneNumber(String submitted, String stored) {
        if (equalsStored(submitted, stored)) {
            return stored;
        }
        if (!isValidPhoneNumber(submitted)) {
            throw new InvalidFieldException("phoneNumber",
                    "phoneNumber must be an optional + and 8 to 15 digits; spaces, -, ., ( and ) are ignored");
        }
        return emptyToNull(normalizePhoneNumber(submitted));
    }

    /** As {@link #acceptPhoneNumber} for a plate; the field error names {@code plate}. */
    public static String acceptPlate(String submitted, String stored) {
        if (equalsStored(submitted, stored)) {
            return stored;
        }
        if (!isValidPlate(submitted)) {
            throw new InvalidFieldException("plate",
                    "plate must be 2 to 10 letters or digits; spaces, - and . are ignored");
        }
        return emptyToNull(normalizePlate(submitted));
    }

    /** Compared after removing leading and trailing White_Space from both sides. */
    private static boolean equalsStored(String submitted, String stored) {
        return stripWhiteSpace(submitted).equals(stripWhiteSpace(stored == null ? "" : stored));
    }

    static String stripWhiteSpace(String value) {
        return EDGE_WHITE_SPACE.matcher(value).replaceAll("");
    }

    private static String emptyToNull(String value) {
        return value.isEmpty() ? null : value;
    }
}
