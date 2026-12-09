package com.parkio.media.application;

import java.util.Locale;

/**
 * Which stored copy of a photo an access URL points at: the stored image, or the small copy made
 * beside it for lists and previews. Media without a small copy (stored before copies were made, or
 * no larger than one) answer a request for the small copy with the original.
 */
public enum MediaVariant {
    ORIGINAL,
    SMALL;

    /** The name on the wire: {@code original} or {@code small}. */
    public String wireName() {
        return name().toLowerCase(Locale.ROOT);
    }

    /** Parses a wire name; anything else is refused. */
    public static MediaVariant fromWireName(String value) {
        for (MediaVariant variant : values()) {
            if (variant.wireName().equals(value)) {
                return variant;
            }
        }
        throw new IllegalArgumentException("Unknown media variant");
    }
}
