package com.parkio.moderation.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.parkio.moderation.application.port.CaseTargetLock;
import com.parkio.moderation.application.port.MediaSpotLinkRepository;
import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.application.port.ModerationOwnerFence;
import com.parkio.moderation.application.port.OutboxEventAppender;
import com.parkio.moderation.application.port.SharerCaseLinkRepository;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationSeverity;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.SharerCaseLink;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;

/** PG-18: the rules of a case about a spot's sharer that hold without the controller and without a database. */
class SharerCasesTest {

    private static final Instant NOW = Instant.parse("2026-12-24T09:00:00Z");

    private final ModerationCaseRepository cases = mock(ModerationCaseRepository.class);
    private final SharerCaseLinkRepository links = mock(SharerCaseLinkRepository.class);
    private final SpotOwners spotOwners = mock(SpotOwners.class);
    private final MediaSpotLinkRepository mediaSpots = mock(MediaSpotLinkRepository.class);
    private final ModerationOwnerFence ownerFence = mock(ModerationOwnerFence.class);
    private final CaseTargetLock targetLock = mock(CaseTargetLock.class);
    private final OutboxEventAppender outbox = mock(OutboxEventAppender.class);
    private final SharerCases sharerCases = new SharerCases(cases, links, spotOwners, mediaSpots, ownerFence,
            targetLock, outbox, Clock.fixed(NOW, ZoneOffset.UTC));

    private final UUID admin = UUID.randomUUID();
    private final UUID sharer = UUID.randomUUID();
    private final UUID spot = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        when(ownerFence.admitWrite(any())).thenReturn(true);
        when(cases.save(any())).thenAnswer(invocation -> invocation.getArgument(0));
    }

    /** Defense in depth: the rule holds for a caller that reaches the service past the controller. */
    @Test
    void theServiceItselfRefusesEverybodyBelowAdmin() {
        UUID anyCase = UUID.randomUUID();

        refused(() -> sharerCases.openFromCase(anyCase, admin, false, ModerationReason.ABUSE_REPORT));
        refused(() -> sharerCases.openFromSpotReview(spot, admin, false, ModerationReason.ABUSE_REPORT));
        refused(() -> sharerCases.linksOf(anyCase, admin, false, false));

        verifyNoInteractions(cases, links, spotOwners, mediaSpots, ownerFence, targetLock, outbox);
    }

    /**
     * The owner a community rejection or verification recorded on the case is the spot's sharer too: a spot created
     * before V20 has no other record of them.
     */
    @Test
    void theOwnerRecordedOnTheCaseIsTheSharer() {
        ModerationCase spotCase = spotCaseOwnedBy(sharer);
        when(cases.findById(spotCase.id())).thenReturn(Optional.of(spotCase));
        when(cases.findActiveByTarget(ModerationTargetType.USER, sharer)).thenReturn(Optional.empty());

        SharerCases.Opened opened =
                sharerCases.openFromCase(spotCase.id(), admin, true, ModerationReason.SPAM_BEHAVIOR);

        assertThat(opened.isNew()).isTrue();
        assertThat(opened.accountCase().targetsUser(sharer)).isTrue();
        assertThat(opened.accountCase().ownerUserId()).isNull();
        ArgumentCaptor<SharerCaseLink> link = ArgumentCaptor.forClass(SharerCaseLink.class);
        verify(links).save(link.capture());
        assertThat(link.getValue()).usingRecursiveComparison().ignoringFields("id")
                .isEqualTo(new SharerCaseLink(UUID.randomUUID(), opened.accountCase().id(), spotCase.id(), spot,
                        ModerationReason.SPAM_BEHAVIOR, admin, true, NOW));
        verify(spotOwners, never()).findOwner(any());
    }

    /** What erasure left on the case is not an account. */
    @Test
    void theErasedOwnerOfACaseIsUnknown() {
        ModerationCase spotCase = spotCaseOwnedBy(AccountErasureHandler.ERASED_USER_SENTINEL);
        when(cases.findById(spotCase.id())).thenReturn(Optional.of(spotCase));

        assertThatThrownBy(() -> sharerCases.openFromCase(spotCase.id(), admin, true, ModerationReason.ABUSE_REPORT))
                .isInstanceOfSatisfying(ModerationException.class,
                        refusal -> assertThat(refusal.errorCode()).isEqualTo(ModerationErrorCode.SPOT_OWNER_UNKNOWN));
        verify(links, never()).save(any());
    }

    /** An erasure of the sharer that committed since their spot was read is seen under the fence. */
    @Test
    void aSharerErasedMeanwhileIsUnknown() {
        when(spotOwners.findOwner(spot)).thenReturn(Optional.of(sharer));
        when(ownerFence.admitWrite(sharer)).thenReturn(false);

        assertThatThrownBy(() -> sharerCases.openFromSpotReview(spot, admin, true, ModerationReason.ABUSE_REPORT))
                .isInstanceOfSatisfying(ModerationException.class,
                        refusal -> assertThat(refusal.errorCode()).isEqualTo(ModerationErrorCode.SPOT_OWNER_UNKNOWN));
        verify(cases, never()).save(any());
        verify(links, never()).save(any());
    }

    /** Both fences come before the account's lock, and the open case is looked for only under it. */
    @Test
    void theFencesComeBeforeTheAccountsLock() {
        when(spotOwners.findOwner(spot)).thenReturn(Optional.of(sharer));

        sharerCases.openFromSpotReview(spot, admin, true, ModerationReason.ABUSE_REPORT);

        InOrder order = inOrder(ownerFence, targetLock, cases, links);
        order.verify(ownerFence).admitWrite(admin);
        order.verify(ownerFence).admitWrite(sharer);
        order.verify(targetLock).lock(ModerationTargetType.USER, sharer);
        order.verify(cases).findActiveByTarget(ModerationTargetType.USER, sharer);
        order.verify(links).save(any());
    }

    private ModerationCase spotCaseOwnedBy(UUID owner) {
        return ModerationCase.open(ModerationTargetType.PARKING_SPOT, spot, owner, ModerationReason.NOT_A_PARKING_SPOT,
                ModerationSeverity.MEDIUM, NOW);
    }

    private static void refused(org.assertj.core.api.ThrowableAssert.ThrowingCallable step) {
        assertThatThrownBy(step).isInstanceOfSatisfying(ModerationException.class,
                refusal -> assertThat(refusal.errorCode()).isEqualTo(ModerationErrorCode.FORBIDDEN));
    }
}
