package com.parkio.user.presentation.dto;

import com.parkio.user.domain.UserProfile;
import java.time.Instant;
import java.util.UUID;

/**
 * The caller's own profile (includes private fields the owner may see).
 *
 * <p>{@code id} is the internal {@code user_profiles.id}. No client uses it, and no endpoint accepts it; the user is
 * {@code authUserId} everywhere. It is still sent because installed web and mobile builds validate this answer with
 * a schema that requires it and would reject the whole profile without it. It can go once the shared schema no
 * longer requires it and the builds that do are no longer in use (after the next mobile release has been adopted).
 */
public record ProfileResponse(
        UUID id,
        UUID authUserId,
        String email,
        String displayName,
        String phoneNumber,
        String city,
        String status,
        Instant createdAt) {

    public static ProfileResponse from(UserProfile p) {
        return new ProfileResponse(p.id(), p.authUserId(), p.email(), p.displayName(),
                p.phoneNumber(), p.city(), p.status().name(), p.createdAt());
    }
}
