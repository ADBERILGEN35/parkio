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

    /** In the order of the profile ids, behind {@code afterProfileId}; {@code null} begins at the front. */
    List<UserPreference> claimDueSmartReturnPrompts(LocalDate promptDate, UUID afterProfileId, int limit);

    /**
     * Never a plan of a local day before {@code today}: an earlier day's plan is never checked (#717).
     * {@code dayStart} is the instant that day starts in the Smart Return zone; no plan of the day returns
     * before it, so the claim reads its index from there and skips earlier days' plans.
     */
    List<UserPreference> claimDueSmartReturnChecks(Instant now, LocalDate today, Instant dayStart, int limit);
}
