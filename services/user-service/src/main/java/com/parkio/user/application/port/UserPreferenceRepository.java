package com.parkio.user.application.port;

import com.parkio.user.domain.UserPreference;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link UserPreference}. */
public interface UserPreferenceRepository {

    UserPreference save(UserPreference preference);

    Optional<UserPreference> findByUserProfileId(UUID userProfileId);

    List<UserPreference> claimDueSmartReturnPrompts(LocalDate promptDate, int limit);

    /** Never a plan of a local day before {@code today}: an earlier day's plan is never checked (#717). */
    List<UserPreference> claimDueSmartReturnChecks(Instant now, LocalDate today, int limit);
}
