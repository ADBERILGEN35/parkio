package com.parkio.auth.application;

import com.parkio.auth.application.event.UserSuspendedEvent;
import com.parkio.auth.application.port.InboxEventRepository;
import com.parkio.auth.application.port.OutboxEventAppender;
import com.parkio.auth.application.port.SuspendedAccounts;
import com.parkio.auth.application.port.SuspendedAccounts.SuspendedAccount;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Sends {@code UserSuspended} once more for every account that is suspended now, for consumers deployed after
 * the suspension (gamification keeps such accounts off its leaderboards). The event carries the suspension's
 * own time, so a consumer that has seen a newer status change ignores it, and a fixed id per suspension, so a
 * second run sends nothing new: auth-service records the id in its inbox when it sends it, as the admin API
 * does, which also keeps its own consumer from applying it again.
 */
@Service
public class UserSuspendedReemissionService {

    /** No moderation case stands behind a re-emission. */
    static final UUID NIL = new UUID(0L, 0L);

    private final SuspendedAccounts accounts;
    private final InboxEventRepository inbox;
    private final OutboxEventAppender outbox;
    private final Clock clock;

    public UserSuspendedReemissionService(SuspendedAccounts accounts, InboxEventRepository inbox,
                                          OutboxEventAppender outbox, Clock clock) {
        this.accounts = accounts;
        this.inbox = inbox;
        this.outbox = outbox;
        this.clock = clock;
    }

    /** One batch in its own transaction: either all of its events are in the outbox or none is. */
    @Transactional
    public BatchResult reemitBatch(UUID afterId, int batchSize, boolean dryRun) {
        List<SuspendedAccount> page = accounts.pageAfter(afterId, batchSize);
        int emitted = 0;
        int alreadyEmitted = 0;
        for (SuspendedAccount account : page) {
            // An account suspended before status times were recorded gets the earliest time, so it never
            // overrides a status a consumer already holds. Not null: consumers require the time, and the event id
            // is derived from it.
            Instant occurredAt = account.statusChangedAt() != null ? account.statusChangedAt() : Instant.EPOCH;
            UUID eventId = eventIdFor(account.userId(), occurredAt);
            boolean fresh = dryRun
                    ? !accounts.alreadyHandled(eventId)
                    : inbox.tryClaim(eventId, UserSuspendedEvent.TYPE, clock.instant());
            if (!fresh) {
                alreadyEmitted++;
                continue;
            }
            if (!dryRun) {
                // Who decided is not known, so no moderator is named.
                outbox.append(new UserSuspendedEvent(eventId, NIL, account.userId(), null, occurredAt, null));
            }
            emitted++;
        }
        UUID lastId = page.isEmpty() ? afterId : page.getLast().userId();
        return new BatchResult(page.size(), emitted, alreadyEmitted, lastId);
    }

    static UUID eventIdFor(UUID userId, Instant occurredAt) {
        return UUID.nameUUIDFromBytes(("parkio-auth:UserSuspended:reemission:" + userId + ":" + occurredAt)
                .getBytes(StandardCharsets.UTF_8));
    }

    /** {@code emitted} counts what a dry run would send. {@code lastUserId} is where the next batch starts. */
    public record BatchResult(int scanned, int emitted, int alreadyEmitted, UUID lastUserId) {
    }
}
