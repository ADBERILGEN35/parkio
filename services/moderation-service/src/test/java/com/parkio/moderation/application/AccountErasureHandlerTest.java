package com.parkio.moderation.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.startsWith;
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

class AccountErasureHandlerTest {

    private static final Instant NOW = Instant.parse("2026-08-14T00:00:00Z");

    private ErasedUserTombstoneJpaRepository tombstones;
    private JdbcTemplate jdbc;
    private ErasureAckOutbox ackOutbox;
    private ModerationOwnerFence ownerFence;
    private SpotOwners spotOwners;
    private AccountErasureHandler handler;

    @BeforeEach
    void setUp() {
        tombstones = mock(ErasedUserTombstoneJpaRepository.class);
        jdbc = mock(JdbcTemplate.class);
        ackOutbox = mock(ErasureAckOutbox.class);
        when(tombstones.save(any())).thenAnswer(invocation -> invocation.getArgument(0));
        ownerFence = mock(ModerationOwnerFence.class);
        spotOwners = mock(SpotOwners.class);
        when(spotOwners.closeSpotsOfErasedOwner(any())).thenReturn(new SpotOwners.Closed(0, 0, 0));
        handler = new AccountErasureHandler(tombstones, jdbc, ackOutbox, ownerFence, spotOwners,
                Clock.fixed(NOW, ZoneOffset.UTC));
    }

    /**
     * #841: erasure closes the moderation of the owner's spots (SpotOwnersTest covers how) after the
     * erasure fence and before the owner id is rewritten to the sentinel: afterwards the owner's cases
     * are no longer theirs.
     */
    @Test
    void closesTheOwnersSpotsAfterTheFenceAndBeforeTheOwnerRewrite() {
        UUID user = UUID.randomUUID();

        handler.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), user, NOW));

        InOrder order = inOrder(ownerFence, tombstones, spotOwners, jdbc);
        order.verify(ownerFence).holdForErasure(user);
        order.verify(tombstones).save(any());
        order.verify(spotOwners).closeSpotsOfErasedOwner(user);
        order.verify(jdbc).update(startsWith("UPDATE moderation_cases SET owner_user_id"),
                eq(AccountErasureHandler.ERASED_USER_SENTINEL), eq(user));
    }

    /**
     * The words the user wrote in reports and appeals are deleted while their id still finds them, before it
     * becomes the sentinel; where the user decided as staff, their id leaves the decision, which stays.
     */
    @Test
    void deletesTheUsersReportAndAppealTextAndTheirIdOnTheirDecisions() {
        UUID user = UUID.randomUUID();
        UUID sentinel = AccountErasureHandler.ERASED_USER_SENTINEL;

        handler.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), user, NOW));

        InOrder reports = inOrder(jdbc);
        reports.verify(jdbc).update("UPDATE user_reports SET description = NULL WHERE reporter_user_id = ?", user);
        reports.verify(jdbc).update(startsWith("UPDATE user_reports SET reporter_user_id"), eq(sentinel), eq(user));
        InOrder appeals = inOrder(jdbc);
        appeals.verify(jdbc).update("UPDATE appeals SET note = NULL, version = version + 1 WHERE appeal_user_id = ?",
                user);
        appeals.verify(jdbc).update(startsWith("UPDATE appeals SET appeal_user_id"), eq(sentinel), eq(user));
        verify(jdbc).update("UPDATE appeals SET resolver_moderator_id = ?, version = version + 1 "
                + "WHERE resolver_moderator_id = ?", sentinel, user);
        verify(jdbc).update("UPDATE moderation_decisions SET moderator_id = ? WHERE moderator_id = ?",
                sentinel, user);
        verify(jdbc).update("UPDATE sharer_case_links SET opened_by = ? WHERE opened_by = ?", sentinel, user);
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
