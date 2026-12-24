package com.parkio.user.infrastructure.persistence.jpa;

import com.parkio.user.infrastructure.persistence.entity.UserPreferenceEntity;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface UserPreferenceJpaRepository extends JpaRepository<UserPreferenceEntity, UUID> {

    Optional<UserPreferenceEntity> findByUserProfileId(UUID userProfileId);

    void deleteByUserProfileId(UUID userProfileId);

    /**
     * Users due the morning prompt on {@code promptDate}: not yet prompted that day, and not answered for it,
     * by the rule of {@code UserPreference.answersFor} (#757, #770):
     * <ul>
     *   <li>no answer given that day ("left by car", "not by car" or a cancel), whatever the return time;</li>
     *   <li>no plan on its way back (its return check not completed) that returns that day or later.</li>
     * </ul>
     * An answer saved without its day counts for {@code smart_return_today_date}. A suspended account is
     * never due: it can no longer answer or switch the feature off. Only the preference rows are locked.
     * The rows up to {@code after} are not read: a run claimed them already.
     */
    @Query(value = """
            SELECT * FROM user_preferences
            WHERE user_profile_id > :after
              AND smart_return_enabled = true
              AND notifications_enabled = true
              AND home_latitude IS NOT NULL
              AND home_longitude IS NOT NULL
              AND EXISTS (SELECT 1 FROM user_profiles p
                          WHERE p.id = user_preferences.user_profile_id AND p.status = 'ACTIVE')
              AND (last_smart_return_prompt_date IS NULL OR last_smart_return_prompt_date <> :promptDate)
              AND COALESCE(smart_return_answered_date, smart_return_today_date) IS DISTINCT FROM :promptDate
              AND NOT (smart_return_today_status IN ('LEFT_BY_CAR', 'RETURN_CHECK_IN_PROGRESS')
                       AND today_return_check_completed_at IS NULL
                       AND smart_return_today_date IS NOT NULL
                       AND smart_return_today_date >= :promptDate)
            ORDER BY user_profile_id
            LIMIT :limit
            FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    List<UserPreferenceEntity> claimDueSmartReturnPrompts(
            @Param("promptDate") LocalDate promptDate,
            @Param("after") UUID after,
            @Param("limit") int limit);

    /** Plans due their return check; as above, never for a suspended account. */
    @Query(value = """
            SELECT * FROM user_preferences
            WHERE smart_return_enabled = true
              AND notifications_enabled = true
              AND home_latitude IS NOT NULL
              AND home_longitude IS NOT NULL
              AND EXISTS (SELECT 1 FROM user_profiles p
                          WHERE p.id = user_preferences.user_profile_id AND p.status = 'ACTIVE')
              AND (smart_return_today_status = 'LEFT_BY_CAR'
                   OR (smart_return_today_status = 'RETURN_CHECK_IN_PROGRESS'
                       AND today_return_check_claim_expires_at <= :now))
              AND today_expected_return_at IS NOT NULL
              AND smart_return_today_date >= :today
              AND today_expected_return_at >= :dayStart
              AND today_return_check_completed_at IS NULL
              AND today_expected_return_at - (reminder_lead_minutes * interval '1 minute') <= :now
            ORDER BY today_expected_return_at
            LIMIT :limit
            FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    List<UserPreferenceEntity> claimDueSmartReturnChecks(
            @Param("now") Instant now,
            @Param("today") LocalDate today,
            @Param("dayStart") Instant dayStart,
            @Param("limit") int limit);
}
