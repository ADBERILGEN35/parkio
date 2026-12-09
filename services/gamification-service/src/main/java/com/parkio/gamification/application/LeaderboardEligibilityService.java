package com.parkio.gamification.application;

import com.parkio.gamification.application.event.UserSuspensionChangedEvent;
import com.parkio.gamification.application.port.GamificationOwnerFence;
import com.parkio.gamification.application.port.InboxEventRepository;
import com.parkio.gamification.application.port.LeaderboardExclusionRepository;
import java.time.Clock;
import java.time.Instant;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Keeps suspended accounts out of the public leaderboard (ai-context/02 ranking criteria) and
 * brings them back when they are restored. Points and levels are not touched. Idempotent through
 * the inbox; an event older than the recorded state is ignored.
 */
@Service
@Transactional
public class LeaderboardEligibilityService {

    public static final String USER_SUSPENDED = "UserSuspended";
    public static final String USER_RESTORED = "UserRestored";

    private final LeaderboardExclusionRepository exclusions;
    private final InboxEventRepository inbox;
    private final GamificationOwnerFence ownerFence;
    private final Clock clock;

    public LeaderboardEligibilityService(LeaderboardExclusionRepository exclusions,
                                         InboxEventRepository inbox,
                                         GamificationOwnerFence ownerFence,
                                         Clock clock) {
        this.exclusions = exclusions;
        this.inbox = inbox;
        this.ownerFence = ownerFence;
        this.clock = clock;
    }

    public void handleUserSuspended(UserSuspensionChangedEvent event) {
        apply(event, true, USER_SUSPENDED);
    }

    public void handleUserRestored(UserSuspensionChangedEvent event) {
        apply(event, false, USER_RESTORED);
    }

    private void apply(UserSuspensionChangedEvent event, boolean suspended, String eventType) {
        if (!inbox.tryClaim(event.eventId(), eventType, clock.instant())) {
            return;
        }
        if (event.userId() == null || !ownerFence.admitWrite(event.userId())) {
            return;
        }
        Instant changedAt = event.occurredAt() != null ? event.occurredAt() : clock.instant();
        exclusions.record(event.userId(), suspended, changedAt);
    }
}
