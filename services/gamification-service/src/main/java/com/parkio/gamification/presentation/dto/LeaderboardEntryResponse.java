package com.parkio.gamification.presentation.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.parkio.gamification.application.LeaderboardPseudonyms;
import com.parkio.gamification.domain.UserLevelProgress;
import java.util.UUID;

/**
 * One ranked leaderboard row. {@code userId} is the caller's real id on their own row and a
 * stable pseudonymous UUID on every other row, so the board cannot be joined with endpoints that
 * take a user id. {@code handle} is the same for every viewer.
 */
public record LeaderboardEntryResponse(
        int rank,
        UUID userId,
        long totalPoints,
        int currentLevel,
        String handle,
        @JsonProperty("isMe") boolean isMe) {

    public static LeaderboardEntryResponse from(int rank, UserLevelProgress p, UUID viewerId,
                                                LeaderboardPseudonyms pseudonyms) {
        boolean me = p.userId().equals(viewerId);
        UUID shownId = me ? p.userId() : pseudonyms.pseudonymFor(p.userId());
        return new LeaderboardEntryResponse(rank, shownId, p.totalPoints(), p.currentLevel(),
                pseudonyms.handleFor(p.userId()), me);
    }
}
