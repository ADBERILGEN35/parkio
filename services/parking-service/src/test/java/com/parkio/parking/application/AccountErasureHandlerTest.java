package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.startsWith;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockingDetails;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.event.UserErasureRequestedEvent;
import com.parkio.parking.application.event.UserErasureRestoreReplayRequestedEvent;
import com.parkio.parking.application.port.ErasureAckOutbox;
import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.domain.event.UserErasureAcknowledgedEvent;
import com.parkio.parking.domain.event.UserErasureRestoreAcknowledgedEvent;
import com.parkio.parking.infrastructure.persistence.jpa.ErasedUserTombstoneJpaRepository;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.TemporalAccessor;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.springframework.jdbc.core.JdbcTemplate;

class AccountErasureHandlerTest {

    private static final Instant NOW = Instant.parse("2026-08-14T00:00:00Z");

    private ErasedUserTombstoneJpaRepository tombstones;
    private JdbcTemplate jdbc;
    private ErasureAckOutbox ackOutbox;
    private AccountErasureHandler handler;

    @BeforeEach
    void setUp() {
        tombstones = mock(ErasedUserTombstoneJpaRepository.class);
        jdbc = mock(JdbcTemplate.class);
        ackOutbox = mock(ErasureAckOutbox.class);
        when(tombstones.save(any())).thenAnswer(invocation -> invocation.getArgument(0));
        ParkingOwnerFence ownerFence = mock(ParkingOwnerFence.class);
        handler = new AccountErasureHandler(
                tombstones, jdbc, ackOutbox, ownerFence, Clock.fixed(NOW, ZoneOffset.UTC));
    }

    @Test
    void successAckIsQueuedAfterLocalErase() {
        UserErasureRequestedEvent event = event();

        handler.handle(event);

        InOrder order = inOrder(tombstones, ackOutbox);
        order.verify(tombstones).save(any());
        ArgumentCaptor<UserErasureAcknowledgedEvent> ack = ArgumentCaptor.forClass(UserErasureAcknowledgedEvent.class);
        order.verify(ackOutbox).append(ack.capture());
        assertThat(ack.getValue().eventId()).isEqualTo(AccountErasureHandler.ackEventId(event));
        assertThat(ack.getValue().erasureRequestId()).isEqualTo(event.erasureRequestId());
        assertThat(ack.getValue().authUserId()).isEqualTo(event.authUserId());
        assertThat(ack.getValue().serviceName()).isEqualTo("parking");
        assertThat(ack.getValue().status()).isEqualTo("SUCCESS");
    }

    @Test
    void redeliveryRerunsEraseWithSameAckIdAndReplayGetsNewId() {
        UserErasureRequestedEvent event = event();
        UserErasureRequestedEvent replay = new UserErasureRequestedEvent(
                UUID.randomUUID(), event.erasureRequestId(), event.authUserId(), NOW);

        handler.handle(event);
        handler.handle(event);
        handler.handle(replay);

        verify(tombstones, times(3)).save(any());
        ArgumentCaptor<UserErasureAcknowledgedEvent> acks = ArgumentCaptor.forClass(UserErasureAcknowledgedEvent.class);
        verify(ackOutbox, times(3)).append(acks.capture());
        List<UUID> ids = acks.getAllValues().stream().map(UserErasureAcknowledgedEvent::eventId).toList();
        assertThat(ids.get(0)).isEqualTo(ids.get(1));
        assertThat(ids.get(2)).isNotEqualTo(ids.get(0));
    }

    @Test
    void failedEraseQueuesNoAck() {
        when(tombstones.save(any())).thenThrow(new IllegalStateException("db down"));

        assertThatThrownBy(() -> handler.handle(event())).isInstanceOf(IllegalStateException.class);

        verify(ackOutbox, never()).append(any());
    }

    @Test
    void ackOutboxFailurePropagatesSoTheEraseRollsBack() {
        doThrow(new IllegalStateException("outbox down")).when(ackOutbox).append(any());

        assertThatThrownBy(() -> handler.handle(event())).isInstanceOf(IllegalStateException.class);
    }

    private static UserErasureRequestedEvent event() {
        return new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), NOW);
    }

    /**
     * #816: the parking domain cannot load an open spot without its photo, so erasure ends the
     * user's open spots before it clears their photos. A spot waiting on moderation fails its
     * review and a published one expires. Each change bumps the version, so a copy another
     * transaction loaded earlier cannot write the spot back, and leaves a history row. Nothing
     * else is queued: the ACK is the only outbox row.
     */
    @Test
    void erasureEndsTheOwnersOpenSpotsBeforeItClearsTheirPhotos() {
        UserErasureRequestedEvent event = event();
        Map<UUID, String> open = new LinkedHashMap<>();
        open.put(UUID.randomUUID(), "PENDING_VALIDATION");
        open.put(UUID.randomUUID(), "PENDING_REVIEW");
        open.put(UUID.randomUUID(), "ACTIVE");
        open.put(UUID.randomUUID(), "VERIFIED");
        open.put(UUID.randomUUID(), "SUSPICIOUS");
        List<Map<String, Object>> rows = new ArrayList<>();
        open.forEach((id, status) -> rows.add(Map.of("id", id, "status", status)));
        when(jdbc.queryForList(startsWith("SELECT id, status FROM parking_spots"), eq(event.authUserId())))
                .thenReturn(rows);

        handler.handle(event);

        List<Statement> updates = updates();
        int photosCleared = indexOf(updates, statement -> statement.sql().contains("media_id = NULL"));
        assertThat(updates.get(photosCleared).sql()).contains("version = version + 1");
        open.forEach((id, previous) -> {
            String ended = previous.startsWith("PENDING_") ? "REVIEW_FAILED" : "EXPIRED";
            int end = indexOf(updates, statement -> statement.sql().startsWith("UPDATE parking_spots SET status")
                    && statement.args().contains(id));
            assertThat(updates.get(end).args()).as(previous).contains(ended);
            assertThat(updates.get(end).sql()).as(previous).contains("version = version + 1");
            int history = indexOf(updates, statement -> statement.sql().startsWith("INSERT INTO parking_spot_status_history")
                    && statement.args().contains(id));
            assertThat(updates.get(history).args()).as(previous).contains(previous, ended, "OWNER_ERASED");
            assertThat(end).as(previous).isLessThan(photosCleared);
            assertThat(history).as(previous).isLessThan(photosCleared);
        });
        verify(ackOutbox).append(any());
        verify(ackOutbox, never()).appendRestoreAck(any());
    }

    /**
     * The tombstone keeps the user id with the erasure instant, so a spot or history row stamped
     * with that instant could be joined back to the user. Ending the spots takes every time it
     * writes from the spot's own rows: no write of the erasure carries a time, sets
     * {@code updated_at} or asks the database for the current time.
     */
    @Test
    void endingTheOwnersSpotsWritesNoTimeOfItsOwn() {
        UserErasureRequestedEvent event = event();
        List<Map<String, Object>> rows = List.of(
                Map.of("id", UUID.randomUUID(), "status", "PENDING_REVIEW"),
                Map.of("id", UUID.randomUUID(), "status", "ACTIVE"));
        when(jdbc.queryForList(startsWith("SELECT id, status FROM parking_spots"), eq(event.authUserId())))
                .thenReturn(rows);

        handler.handle(event);

        List<Statement> updates = updates();
        assertThat(updates).anyMatch(statement -> statement.sql().startsWith("UPDATE parking_spots SET status"));
        assertThat(updates).anyMatch(statement -> statement.sql().startsWith("INSERT INTO parking_spot_status_history"));
        assertThat(updates).allSatisfy(statement -> {
            assertThat(statement.args()).as(statement.sql())
                    .noneMatch(arg -> arg instanceof Date || arg instanceof TemporalAccessor);
            assertThat(statement.sql())
                    .doesNotContainIgnoringCase("updated_at =")
                    .doesNotContainIgnoringCase("now()")
                    .doesNotContainIgnoringCase("current_timestamp");
        });
    }

    @Test
    void erasureWithoutOpenSpotsChangesNoSpotStatus() {
        handler.handle(event());

        assertThat(updates()).noneMatch(statement -> statement.sql().startsWith("UPDATE parking_spots SET status")
                || statement.sql().startsWith("INSERT INTO parking_spot_status_history"));
    }

    private record Statement(String sql, List<Object> args) {
    }

    /** Every {@code JdbcTemplate.update} the handler ran, in order, with its arguments. */
    private List<Statement> updates() {
        return mockingDetails(jdbc).getInvocations().stream()
                .filter(invocation -> invocation.getMethod().getName().equals("update"))
                .map(invocation -> {
                    Object[] arguments = invocation.getArguments();
                    return new Statement((String) arguments[0],
                            Arrays.asList(arguments).subList(1, arguments.length));
                })
                .toList();
    }

    private static int indexOf(List<Statement> statements, Predicate<Statement> match) {
        List<Integer> hits = new ArrayList<>();
        for (int i = 0; i < statements.size(); i++) {
            if (match.test(statements.get(i))) {
                hits.add(i);
            }
        }
        assertThat(hits).as("matching statements").hasSize(1);
        return hits.get(0);
    }

    @Test
    void restoreReplayErasesThenQueuesTheAttemptBoundAck() {
        UserErasureRestoreReplayRequestedEvent replay = restoreReplay();

        handler.replayForRestore(replay);

        InOrder order = inOrder(tombstones, ackOutbox);
        order.verify(tombstones).save(any());
        ArgumentCaptor<UserErasureRestoreAcknowledgedEvent> ack =
                ArgumentCaptor.forClass(UserErasureRestoreAcknowledgedEvent.class);
        order.verify(ackOutbox).appendRestoreAck(ack.capture());
        assertThat(ack.getValue().eventId()).isEqualTo(AccountErasureHandler.restoreAckEventId(replay));
        assertThat(ack.getValue().recoveryAttemptId()).isEqualTo(replay.recoveryAttemptId());
        assertThat(ack.getValue().restoredDatasetId()).isEqualTo(replay.restoredDatasetId());
        assertThat(ack.getValue().erasureSetDigest()).isEqualTo(replay.erasureSetDigest());
        assertThat(ack.getValue().authUserId()).isEqualTo(replay.authUserId());
        assertThat(ack.getValue().serviceName()).isEqualTo("parking");
        assertThat(ack.getValue().status()).isEqualTo("SUCCESS");
        assertThat(ack.getValue().occurredAt()).isEqualTo(NOW);
    }

    @Test
    void aRestoreRedeliveryReDerivesTheAckIdAndAnotherAttemptGetsANewOne() {
        UserErasureRestoreReplayRequestedEvent replay = restoreReplay();
        UserErasureRestoreReplayRequestedEvent redelivered = new UserErasureRestoreReplayRequestedEvent(
                replay.eventId(), replay.recoveryAttemptId(), replay.restoredDatasetId(), replay.erasureSetDigest(),
                replay.authUserId(), replay.erasedAt(), replay.occurredAt());
        UserErasureRestoreReplayRequestedEvent anotherAttempt = new UserErasureRestoreReplayRequestedEvent(
                UUID.randomUUID(), UUID.randomUUID(), replay.restoredDatasetId(), replay.erasureSetDigest(),
                replay.authUserId(), replay.erasedAt(), replay.occurredAt());

        assertThat(AccountErasureHandler.restoreAckEventId(redelivered))
                .isEqualTo(AccountErasureHandler.restoreAckEventId(replay));
        assertThat(AccountErasureHandler.restoreAckEventId(anotherAttempt))
                .isNotEqualTo(AccountErasureHandler.restoreAckEventId(replay));
    }

    private static UserErasureRestoreReplayRequestedEvent restoreReplay() {
        return new UserErasureRestoreReplayRequestedEvent(UUID.randomUUID(), UUID.randomUUID(),
                "backup-stamp-2026-10-03", "d".repeat(64), UUID.randomUUID(),
                Instant.parse("2026-09-29T08:16:00Z"), NOW);
    }
}
