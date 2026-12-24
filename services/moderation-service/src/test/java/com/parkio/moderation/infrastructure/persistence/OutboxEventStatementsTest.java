package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.port.ErasureAckOutbox;
import com.parkio.moderation.application.port.OutboxEventAppender;
import com.parkio.moderation.domain.event.UserErasureAcknowledgedEvent;
import com.parkio.moderation.domain.event.UserSuspendedEvent;
import com.parkio.moderation.infrastructure.persistence.entity.OutboxEventEntity;
import com.parkio.moderation.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import jakarta.persistence.EntityManagerFactory;
import java.time.Instant;
import java.util.UUID;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/** A new outbox row gets its id from the code, so nothing has to ask the database whether it exists. */
@SpringBootTest
class OutboxEventStatementsTest {

    private static final Instant AT = Instant.parse("2026-12-24T12:00:00Z");

    private final UUID eventId = UUID.randomUUID();

    @Autowired private OutboxEventAppender events;
    @Autowired private ErasureAckOutbox acknowledgements;
    @Autowired private OutboxEventJpaRepository rows;
    @Autowired private EntityManagerFactory entityManagerFactory;

    /** The other Spring tests share this database and these statistics. */
    @AfterEach
    void removeWhatThisTestLeft() {
        statistics().setStatisticsEnabled(false);
        rows.delete(storedRow());
    }

    @Test
    void anEventIsOneInsert() {
        assertThat(statementsOf(() -> events.append(event()))).isEqualTo(1);
    }

    /** The one read asks by event id: a deletion delivered twice is acknowledged once. */
    @Test
    void anAcknowledgementIsTheLookupByEventIdAndOneInsert() {
        UserErasureAcknowledgedEvent acknowledgement = new UserErasureAcknowledgedEvent(
                eventId, UUID.randomUUID(), UUID.randomUUID(), "moderation", "SUCCESS", AT);

        assertThat(statementsOf(() -> acknowledgements.append(acknowledgement))).isEqualTo(2);
        assertThat(statementsOf(() -> acknowledgements.append(acknowledgement))).isEqualTo(1);
    }

    @Test
    void aStoredRowIsChangedAndNotInsertedAgain() {
        events.append(event());
        OutboxEventEntity stored = storedRow();
        stored.markPublished();

        rows.save(stored);

        assertThat(storedRow().isPublished()).isTrue();
    }

    private UserSuspendedEvent event() {
        return new UserSuspendedEvent(eventId, UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), AT,
                "ABUSE_REPORT");
    }

    private OutboxEventEntity storedRow() {
        return rows.findAll().stream().filter(row -> eventId.equals(row.getEventId())).findFirst().orElseThrow();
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
