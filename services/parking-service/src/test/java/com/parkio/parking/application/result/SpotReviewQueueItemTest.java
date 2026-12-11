package com.parkio.parking.application.result;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ModerationPolicy;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import java.time.Duration;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** The queue's timing fields follow the approval's own rule at every instant around the deadline. */
class SpotReviewQueueItemTest {

    private static final Instant CREATED_AT = Instant.parse("2026-06-07T12:00:00Z");
    private static final ModerationPolicy POLICY = new ModerationPolicy(
            Duration.ofMinutes(10), Duration.ofMinutes(2), Duration.ofMinutes(1), 3,
            Duration.ofMinutes(15), Duration.ofMinutes(30));

    @ParameterizedTest(name = "{0} after submission -> too late {1}, {2} s left")
    @CsvSource({
            "PT0S,              false, 1800",
            "PT29M58.5S,        false, 1",
            "PT29M59S,          false, 1",
            "PT29M59.000000001S, false, 0",
            "PT29M59.999999999S, false, 0",
            "PT30M,             true,  0",
            "PT30M0.000000001S, true,  0",
            "PT2H,              true,  0"
    })
    void tooLateAndSecondsLeftFollowTheApprovalRule(String sinceSubmission, boolean tooLate, long secondsLeft) {
        ParkingSpot spot = inReview();
        Instant now = CREATED_AT.plus(Duration.parse(sinceSubmission));

        SpotReviewQueueItem item = SpotReviewQueueItem.at(spot, POLICY, false, now);

        assertThat(item.publishableUntil()).isEqualTo(CREATED_AT.plus(Duration.ofMinutes(30)));
        assertThat(item.approvalTooLate()).isEqualTo(tooLate);
        // The approval publishes exactly when the policy still allows it at that instant.
        assertThat(item.approvalTooLate()).isEqualTo(!POLICY.isStillPublishable(spot.createdAt(), now));
        assertThat(item.reviewSecondsLeft()).isEqualTo(secondsLeft);
    }

    @Test
    void submittedByRequesterIsKept() {
        assertThat(SpotReviewQueueItem.at(inReview(), POLICY, true, CREATED_AT).submittedByRequester()).isTrue();
        assertThat(SpotReviewQueueItem.at(inReview(), POLICY, false, CREATED_AT).submittedByRequester()).isFalse();
    }

    @Test
    void secondsLeftAreNeverNegative() {
        assertThatThrownBy(() -> new SpotReviewQueueItem(
                inReview(), CREATED_AT.plus(Duration.ofMinutes(30)), false, false, -1))
                .isInstanceOf(IllegalArgumentException.class);
    }

    private static ParkingSpot inReview() {
        return new ParkingSpot(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), 41.0, 29.0,
                null, null, false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL, Set.of(), ParkingSpotStatus.PENDING_REVIEW, 0.5, 0, 0,
                null, CREATED_AT, CREATED_AT, 0L,
                null, CREATED_AT.plus(Duration.ofMinutes(15)), 1, null, null, null);
    }
}
