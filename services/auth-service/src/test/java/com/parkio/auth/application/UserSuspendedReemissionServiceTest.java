package com.parkio.auth.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.application.UserSuspendedReemissionService.BatchResult;
import com.parkio.auth.application.event.UserRestoredEvent;
import com.parkio.auth.application.event.UserSuspendedEvent;
import com.parkio.auth.application.port.InboxEventRepository;
import com.parkio.auth.application.port.OutboxEventAppender;
import com.parkio.auth.application.port.SuspendedAccounts;
import com.parkio.auth.domain.event.UserErasureRequestedEvent;
import com.parkio.auth.domain.event.UserErasureRestoreReplayRequestedEvent;
import com.parkio.auth.domain.event.UserRegisteredEvent;
import com.parkio.auth.domain.event.UserSessionsRevokedEvent;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class UserSuspendedReemissionServiceTest {

    private static final Instant NOW = Instant.parse("2026-12-09T12:00:00Z");
    private static final Instant SUSPENDED_AT = Instant.parse("2026-11-01T08:00:00Z");
    private static final UUID NIL = new UUID(0L, 0L);

    private final FakeAccounts accounts = new FakeAccounts();
    private final FakeInbox inbox = new FakeInbox();
    private final FakeOutbox outbox = new FakeOutbox();
    private final UserSuspendedReemissionService service =
            new UserSuspendedReemissionService(accounts, inbox, outbox, Clock.fixed(NOW, ZoneOffset.UTC));

    @Test
    void aDryRunCountsWhatItWouldSendAndWritesNothing() {
        accounts.add(UUID.randomUUID(), SUSPENDED_AT);
        accounts.add(UUID.randomUUID(), null);

        BatchResult result = service.reemitBatch(null, 10, true);

        assertThat(result.scanned()).isEqualTo(2);
        assertThat(result.emitted()).isEqualTo(2);
        assertThat(outbox.suspended).isEmpty();
        assertThat(inbox.claimed).isEmpty();
    }

    @Test
    void eachSuspendedAccountIsSentOnceWithTheTimeOfItsSuspension() {
        UUID dated = accounts.add(UUID.randomUUID(), SUSPENDED_AT);
        UUID undated = accounts.add(UUID.randomUUID(), null);

        BatchResult first = service.reemitBatch(null, 10, false);
        BatchResult second = service.reemitBatch(null, 10, false);

        assertThat(first.emitted()).isEqualTo(2);
        assertThat(second.emitted()).isZero();
        assertThat(second.alreadyEmitted()).isEqualTo(2);
        assertThat(outbox.suspended).hasSize(2);
        assertThat(outbox.suspended).allSatisfy(event -> {
            assertThat(event.caseId()).isEqualTo(NIL);
            // Who decided is not known, so no one is named (the all-zero id read as a real moderator).
            assertThat(event.moderatorId()).isNull();
            // Not a panel decision: moderation-service records no case for it.
            assertThat(event.origin()).isNull();
            // Recorded in the inbox, so auth-service's own consumer does not apply it again.
            assertThat(inbox.claimed).contains(event.eventId());
        });
        assertThat(outbox.suspended).filteredOn(event -> event.userId().equals(dated)).singleElement()
                .extracting(UserSuspendedEvent::occurredAt).isEqualTo(SUSPENDED_AT);
        // Unknown time: the earliest one, so no consumer's newer status is overridden.
        assertThat(outbox.suspended).filteredOn(event -> event.userId().equals(undated)).singleElement()
                .extracting(UserSuspendedEvent::occurredAt).isEqualTo(Instant.EPOCH);
    }

    @Test
    void aLaterSuspensionOfTheSameAccountIsANewEvent() {
        UUID user = UUID.randomUUID();
        assertThat(UserSuspendedReemissionService.eventIdFor(user, SUSPENDED_AT))
                .isEqualTo(UserSuspendedReemissionService.eventIdFor(user, SUSPENDED_AT))
                .isNotEqualTo(UserSuspendedReemissionService.eventIdFor(user, SUSPENDED_AT.plusSeconds(1)));
    }

    @Test
    void batchesWalkTheAccountsInIdOrder() {
        for (int i = 0; i < 5; i++) {
            accounts.add(UUID.randomUUID(), SUSPENDED_AT);
        }

        BatchResult first = service.reemitBatch(null, 3, false);
        BatchResult second = service.reemitBatch(first.lastUserId(), 3, false);

        assertThat(first.scanned()).isEqualTo(3);
        assertThat(second.scanned()).isEqualTo(2);
        assertThat(outbox.suspended).extracting(UserSuspendedEvent::userId).doesNotHaveDuplicates().hasSize(5);
    }

    private static final class FakeAccounts implements SuspendedAccounts {
        private final List<SuspendedAccount> rows = new ArrayList<>();

        UUID add(UUID id, Instant changedAt) {
            rows.add(new SuspendedAccount(id, changedAt));
            rows.sort(Comparator.comparing(SuspendedAccount::userId));
            return id;
        }

        @Override
        public List<SuspendedAccount> pageAfter(UUID afterId, int limit) {
            return rows.stream().filter(row -> afterId == null || row.userId().compareTo(afterId) > 0)
                    .limit(limit).toList();
        }

        @Override
        public boolean alreadyHandled(UUID eventId) {
            return false;
        }
    }

    private static final class FakeInbox implements InboxEventRepository {
        private final Set<UUID> claimed = new HashSet<>();

        @Override
        public boolean tryClaim(UUID eventId, String eventType, Instant processedAt) {
            return claimed.add(eventId);
        }
    }

    private static final class FakeOutbox implements OutboxEventAppender {
        private final List<UserSuspendedEvent> suspended = new ArrayList<>();

        @Override
        public void append(UserRegisteredEvent event) {
        }

        @Override
        public void append(UserSuspendedEvent event) {
            suspended.add(event);
        }

        @Override
        public void append(UserRestoredEvent event) {
        }

        @Override
        public void append(UserErasureRequestedEvent event) {
        }

        @Override
        public void append(UserErasureRestoreReplayRequestedEvent event) {
        }

        @Override
        public void append(UserSessionsRevokedEvent event) {
        }

        @Override
        public void append(com.parkio.auth.domain.event.UserRegistrationRestartedEvent event) {
        }

        @Override
        public int forgetRegistrationDetails(java.util.UUID userId, String tombstoneEmail) {
            return 0;
        }
    }
}
