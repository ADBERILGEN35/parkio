package com.parkio.parking.application.port;

import java.time.Instant;
import java.util.Locale;
import java.util.UUID;

/**
 * Port for obtaining a short-lived signed access URL for a media object from
 * media-service. Used only after parking has authorized the requester against
 * spot-visibility rules — the media side trusts this caller and performs no
 * ownership check of its own.
 *
 * <p>Implementations must fail safely: a media-service outage surfaces as a
 * {@link com.parkio.parking.domain.exception.ParkingException} with
 * {@code MEDIA_ACCESS_UNAVAILABLE} (mapped to 503), never as a leaked transport
 * error.
 */
public interface MediaAccessPort {

    /**
     * Requests a signed GET URL for the {@code variant} copy of {@code mediaId}.
     * {@code requesterUserId} is forwarded for audit logging only.
     */
    MediaAccessGrant requestAccessUrl(UUID mediaId, UUID requesterUserId, Variant variant);

    /**
     * Signed access grant: the URL is short-lived and never persisted. {@code variant} is the
     * copy the URL serves, which can be the original when a small copy was asked for.
     */
    record MediaAccessGrant(UUID mediaId, String accessUrl, Instant expiresAt, Variant variant) {
    }

    /**
     * Which stored copy of a photo is wanted: the stored image, or the small copy media-service
     * makes for lists and previews. Wire names are lower case.
     */
    enum Variant {
        ORIGINAL,
        SMALL;

        public String wireName() {
            return name().toLowerCase(Locale.ROOT);
        }

        /** Parses a wire name; anything else is refused with an {@link IllegalArgumentException}. */
        public static Variant fromWireName(String value) {
            for (Variant variant : values()) {
                if (variant.wireName().equals(value)) {
                    return variant;
                }
            }
            throw new IllegalArgumentException("variant must be original or small");
        }
    }
}
