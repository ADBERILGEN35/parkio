package com.parkio.gamification.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.gamification.application.port.OutboxEventAppender;
import com.parkio.gamification.application.port.PointTransactionRepository;
import com.parkio.gamification.domain.PointDirection;
import com.parkio.gamification.domain.PointSourceType;
import com.parkio.gamification.domain.PointTransaction;
import com.parkio.gamification.domain.event.PointsEarnedEvent;
import com.parkio.gamification.infrastructure.persistence.entity.OutboxEventEntity;
import com.parkio.gamification.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import com.parkio.gamification.infrastructure.persistence.jpa.PointTransactionJpaRepository;
import jakarta.persistence.EntityManagerFactory;
import java.time.Instant;
import java.util.UUID;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/**
 * New outbox and ledger rows get their id from the code, so nothing has to ask the database whether they exist.
 * One claimed or verified spot writes two ledger rows and up to five events.
 */
@SpringBootTest
class AppendOnlyRowStatementsTest {

    private static final Instant AT = Instant.parse("2026-12-24T12:00:00Z");

    private final UUID eventId = UUID.randomUUID();
    private final UUID userId = UUID.randomUUID();

    @Autowired private OutboxEventAppender events;
    @Autowired private PointTransactionRepository ledger;
    @Autowired private OutboxEventJpaRepository eventRows;
    @Autowired private PointTransactionJpaRepository ledgerRows;
    @Autowired private EntityManagerFactory entityManagerFactory;

    /** The other Spring tests share this database and these statistics. */
    @AfterEach
    void removeWhatThisTestLeft() {
        statistics().setStatisticsEnabled(false);
        eventRows.deleteAll(eventRows.findAll().stream().filter(row -> eventId.equals(row.getEventId())).toList());
        ledgerRows.deleteAll(ledgerRows.findAll().stream().filter(row -> userId.equals(row.getUserId())).toList());
    }

    /** The one read asks by event id: an event that is delivered twice is queued once. */
    @Test
    void anEventIsTheLookupByEventIdAndOneInsert() {
        PointsEarnedEvent event = event();

        assertThat(statementsOf(() -> events.append(event))).isEqualTo(2);
        assertThat(statementsOf(() -> events.append(event))).isEqualTo(1);
    }

    @Test
    void aLedgerRowIsOneInsert() {
        PointTransaction reward = PointTransaction.record(userId, "synthetic:" + eventId, PointSourceType.PARKING_CLAIMED,
                PointDirection.EARNED, 5, eventId, UUID.randomUUID(), AT);

        assertThat(statementsOf(() -> ledger.save(reward))).isEqualTo(1);
        assertThat(ledger.findRecentByUserId(userId, 10)).extracting(PointTransaction::id).containsExactly(reward.id());
    }

    @Test
    void aStoredRowIsChangedAndNotInsertedAgain() {
        events.append(event());
        OutboxEventEntity stored = storedEvent();
        stored.markPublished();

        eventRows.save(stored);

        assertThat(storedEvent().isPublished()).isTrue();
    }

    private PointsEarnedEvent event() {
        return new PointsEarnedEvent(eventId, userId, 25L, PointSourceType.PARKING_VERIFIED, 25L, UUID.randomUUID(),
                AT, 0L, false);
    }

    private OutboxEventEntity storedEvent() {
        return eventRows.findAll().stream().filter(row -> eventId.equals(row.getEventId())).findFirst().orElseThrow();
    }

    private long statementsOf(Runnable work) {
        Statistics statistics = statistics();
        statistics.setStatisticsEnabled(true);
        statistics.clear();
        work.run();
        return statistics.getPrepareStatementCount();
    }

    private Statistics statistics() {
        return entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
    }
}
