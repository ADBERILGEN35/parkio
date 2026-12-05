package com.parkio.moderation.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.startsWith;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.moderation.application.event.UserErasureRequestedEvent;
import com.parkio.moderation.application.event.UserErasureRestoreReplayRequestedEvent;
import com.parkio.moderation.application.port.ErasureAckOutbox;
import com.parkio.moderation.application.port.ModerationOwnerFence;
import com.parkio.moderation.application.port.SpotModerationLock;
import com.parkio.moderation.domain.event.UserErasureAcknowledgedEvent;
import com.parkio.moderation.domain.event.UserErasureRestoreAcknowledgedEvent;
import com.parkio.moderation.infrastructure.persistence.jpa.ErasedUserTombstoneJpaRepository;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;

class AccountErasureHandlerTest {

    private static final Instant NOW = Instant.parse("2026-08-14T00:00:00Z");

    private ErasedUserTombstoneJpaRepository tombstones;
    private JdbcTemplate jdbc;
    private ErasureAckOutbox ackOutbox;
    private ModerationOwnerFence ownerFence;
    private SpotModerationLock spotLock;
    private AccountErasureHandler handler;

    @BeforeEach
    void setUp() {
        tombstones = mock(ErasedUserTombstoneJpaRepository.class);
        jdbc = mock(JdbcTemplate.class);
        ackOutbox = mock(ErasureAckOutbox.class);
        when(tombstones.save(any())).thenAnswer(invocation -> invocation.getArgument(0));
        ownerFence = mock(ModerationOwnerFence.class);
        spotLock = mock(SpotModerationLock.class);
        handler = new AccountErasureHandler(tombstones, jdbc, ackOutbox, ownerFence, spotLock,
                Clock.fixed(NOW, ZoneOffset.UTC));
    }

    /**
     * #841: erasure closes the owner's open spot cases, taking each spot's lock first, as every path
     * that writes a spot's case does (#814). It may lock several spots, so it takes them in one fixed
     * order: ascending spot id compared as unsigned bytes, the order PostgreSQL sorts uuids in (V19
     * locks in that order too). A lock row it creates is stamped with the case's own opening time,
     * never the clock: nothing erasure writes may carry the time of the erasure. All of it happens
     * after the erasure fence and before the owner id is rewritten to the sentinel.
     */
    @Test
    void locksTheOwnersSpotsInUnsignedSpotIdOrderWithTheCasesOwnTimeBeforeTheOwnerRewrite() {
        UUID user = UUID.randomUUID();
        UUID first = UUID.fromString("10000000-0000-4000-8000-000000000000");
        UUID second = UUID.fromString("70000000-0000-4000-8000-000000000000");
        UUID third = UUID.fromString("f0000000-0000-4000-8000-000000000000"); // negative as a signed long
        Instant firstOpened = Instant.parse("2026-08-01T10:00:00Z");
        Instant secondOpened = Instant.parse("2026-08-02T11:00:00Z");
        Instant thirdOpened = Instant.parse("2026-08-03T12:00:00Z");
        doReturn(List.of(
                new AccountErasureHandler.SpotToClose(third, thirdOpened),
                new AccountErasureHandler.SpotToClose(first, firstOpened),
                new AccountErasureHandler.SpotToClose(second, secondOpened)))
                .when(jdbc).query(startsWith("SELECT target_id"), any(RowMapper.class), eq(user));

        handler.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), user, NOW));

        InOrder order = inOrder(ownerFence, spotLock, jdbc);
        order.verify(ownerFence).holdForErasure(user);
        order.verify(spotLock).lock(first, firstOpened);
        order.verify(spotLock).lock(second, secondOpened);
        order.verify(spotLock).lock(third, thirdOpened);
        order.verify(jdbc).update(startsWith("UPDATE moderation_cases SET owner_user_id"),
                eq(AccountErasureHandler.ERASED_USER_SENTINEL), eq(user));
        verify(spotLock, never()).lock(any(UUID.class));
        verify(spotLock, never()).lock(any(UUID.class), eq(NOW));
    }

    @Test
    void anOwnerWithNoOpenSpotCaseTakesNoSpotLock() {
        handler.handle(event());

        verify(spotLock, never()).lock(any(UUID.class));
        verify(spotLock, never()).lock(any(UUID.class), any(Instant.class));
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
        assertThat(ack.getValue().serviceName()).isEqualTo("moderation");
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
        assertThat(ack.getValue().serviceName()).isEqualTo("moderation");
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
