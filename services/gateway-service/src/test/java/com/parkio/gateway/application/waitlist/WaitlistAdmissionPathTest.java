package com.parkio.gateway.application.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionOperations;
import reactor.core.publisher.Mono;
import reactor.core.scheduler.Schedulers;

/**
 * The public waitlist paths: the limit runs before any database work and that work stays off the
 * event loop; an address whose last link expired can always get a new one; a resend that cannot
 * be delivered leaves the link already delivered working; confirm and unsubscribe have a limit of
 * their own that never blocks them when the limiter is unreachable.
 */
class WaitlistAdmissionPathTest {

    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
    private static final String EMAIL = "driver@parkio.dev";

    private final WaitlistInterestRepository repository = mock(WaitlistInterestRepository.class);
    private final WaitlistEmailSender emailSender = mock(WaitlistEmailSender.class);
    private final WaitlistRateLimiter rateLimiter = mock(WaitlistRateLimiter.class);
    private WaitlistHasher hasher;
    private WaitlistApplicationService service;

    @BeforeEach
    void setUp() {
        WaitlistProperties properties = new WaitlistProperties();
        properties.setHashSecret("unit-test-hash-secret-32chars-min!!");
        properties.setAdmissionsEnabled(true);
        properties.setConsentRequired(true);
        hasher = new WaitlistHasher(properties);
        when(rateLimiter.check(anyString(), anyString())).thenReturn(Mono.empty());
        when(rateLimiter.checkTokenAttempt(anyString())).thenReturn(Mono.empty());
        service = new WaitlistApplicationService(repository, hasher, rateLimiter, emailSender,
                () -> Optional.of(() -> { }), properties, mock(WaitlistOpsNotifier.class), TransactionOperations.withoutTransaction(),
                Clock.fixed(NOW, ZoneOffset.UTC));
    }

    @Test
    void submitAndResendDoTheirDatabaseWorkOffTheEventLoop() {
        List<Boolean> onEventLoop = new CopyOnWriteArrayList<>();
        when(repository.findByEmailHash(anyString())).thenAnswer(call -> {
            onEventLoop.add(Schedulers.isInNonBlockingThread());
            return Optional.empty();
        });
        when(repository.insertPendingIfAbsent(any(), any())).thenAnswer(call -> {
            onEventLoop.add(Schedulers.isInNonBlockingThread());
            return false;
        });

        Mono.defer(() -> service.submit(validSubmit())).subscribeOn(Schedulers.parallel()).block();
        Mono.defer(() -> service.resend(EMAIL, "198.51.100.7")).subscribeOn(Schedulers.parallel()).block();

        assertThat(onEventLoop).isNotEmpty().containsOnly(false);
    }

    @Test
    void anAttemptOverTheLimitDoesNoDatabaseWork() {
        when(rateLimiter.check(anyString(), anyString()))
                .thenReturn(Mono.error(new WaitlistRateLimitExceededException(Duration.ofMinutes(5))));

        assertThatThrownBy(() -> service.submit(validSubmit()).block())
                .isInstanceOf(WaitlistRateLimitExceededException.class);
        assertThatThrownBy(() -> service.resend(EMAIL, "198.51.100.7").block())
                .isInstanceOf(WaitlistRateLimitExceededException.class);

        verifyNoInteractions(repository, emailSender);
    }

    @Test
    void anAddressWhoseLastLinkExpiredGetsANewOneAfterTheResendBudget() {
        WaitlistInterest row = pending(5, NOW.minus(Duration.ofHours(1)), NOW.minus(Duration.ofHours(49)));
        when(repository.findByEmailHash(anyString())).thenReturn(Optional.of(row));
        when(repository.claimPendingVerification(eq(row.emailHash()), eq(7L), anyString(), anyString(), any(), any(),
                any())).thenReturn(OptionalLong.of(8L));

        service.submit(validSubmit()).block();

        verify(emailSender, times(1)).sendConfirmation(eq(EMAIL), anyString(), anyString(), anyString());
    }

    @Test
    void theResendBudgetStillHoldsWhileTheLastLinkIsUsable() {
        WaitlistInterest row = pending(5, NOW.plus(Duration.ofHours(1)), NOW.minus(Duration.ofHours(47)));
        when(repository.findByEmailHash(anyString())).thenReturn(Optional.of(row));

        service.submit(validSubmit()).block();

        verify(repository, never()).claimPendingVerification(anyString(), anyLong(), anyString(), anyString(), any(),
                any(), any());
        verifyNoInteractions(emailSender);
    }

    @Test
    void aResendThatCannotBeDeliveredLeavesTheDeliveredLinkWorking() {
        Instant expiresAt = NOW.plus(Duration.ofHours(30));
        WaitlistInterest row = pending(1, expiresAt, NOW.minus(Duration.ofHours(18)));
        when(repository.findByEmailHash(anyString())).thenReturn(Optional.of(row));
        when(repository.claimPendingVerification(eq(row.emailHash()), eq(7L), anyString(), anyString(), any(), any(),
                any())).thenReturn(OptionalLong.of(8L));
        when(repository.restoreFailedVerificationClaim(anyString(), anyLong(), anyString(), anyString(), any()))
                .thenReturn(true);
        doThrow(new RuntimeException("provider down"))
                .when(emailSender).sendConfirmation(anyString(), anyString(), anyString(), anyString());

        service.resend(EMAIL, "198.51.100.7").block();

        verify(repository).restoreFailedVerificationClaim(row.emailHash(), 8L, "earlier-verification-hash",
                "earlier-withdraw-hash", expiresAt);
        verify(repository, never()).releaseFailedVerificationClaim(anyString(), anyLong());
    }

    @Test
    void confirmAndUnsubscribeOverTheirLimitDoNoDatabaseWork() {
        when(rateLimiter.checkTokenAttempt(anyString()))
                .thenReturn(Mono.error(new WaitlistRateLimitExceededException(Duration.ofMinutes(5))));

        assertThatThrownBy(() -> service.confirm("some-link-value", "198.51.100.7").block())
                .isInstanceOf(WaitlistRateLimitExceededException.class);
        assertThatThrownBy(() -> service.withdraw("some-link-value", "198.51.100.7").block())
                .isInstanceOf(WaitlistRateLimitExceededException.class);

        verifyNoInteractions(repository);
    }

    @Test
    void confirmAndUnsubscribeGoAheadWhenTheLimiterIsUnreachable() {
        when(rateLimiter.checkTokenAttempt(anyString()))
                .thenReturn(Mono.error(new IllegalStateException("redis down")));

        assertThatThrownBy(() -> service.confirm("some-link-value", "198.51.100.7").block())
                .isInstanceOf(WaitlistTokenException.class);
        assertThatThrownBy(() -> service.withdraw("some-link-value", "198.51.100.7").block())
                .isInstanceOf(WaitlistTokenException.class);

        verify(repository, atLeastOnce()).confirmByTokenHash(anyString(), any());
        verify(repository, atLeastOnce()).withdrawByTokenHash(anyString(), any());
    }

    /** Two presses at once: the one whose update comes second is told the same and sends no second notice. */
    @Test
    void aWithdrawalOvertakenByAnotherWithTheSameLinkSucceedsWithoutANotice() {
        when(repository.findByWithdrawTokenHash(anyString()))
                .thenReturn(Optional.of(rowWith(WaitlistStatus.CONFIRMED)))
                .thenReturn(Optional.of(rowWith(WaitlistStatus.WITHDRAWN)));
        when(repository.withdrawByTokenHash(anyString(), any())).thenReturn(false);

        service.withdraw("some-link-value").block();

        verifyNoInteractions(emailSender);
    }

    /** "You are off the list" is said only when the row says so. */
    @Test
    void aWithdrawalThatChangedNothingOnALiveRowIsNotReportedAsDone() {
        when(repository.findByWithdrawTokenHash(anyString()))
                .thenReturn(Optional.of(rowWith(WaitlistStatus.CONFIRMED)));
        when(repository.withdrawByTokenHash(anyString(), any())).thenReturn(false);

        assertThatThrownBy(() -> service.withdraw("some-link-value").block())
                .isInstanceOf(WaitlistTokenException.class);
    }

    private WaitlistInterest rowWith(WaitlistStatus status) {
        return row(status, 0, NOW.plus(Duration.ofHours(1)), NOW.minus(Duration.ofHours(1)));
    }

    private WaitlistInterest pending(int resendCount, Instant expiresAt, Instant sentAt) {
        return row(WaitlistStatus.PENDING, resendCount, expiresAt, sentAt);
    }

    private WaitlistInterest row(WaitlistStatus status, int resendCount, Instant expiresAt, Instant sentAt) {
        return new WaitlistInterest(UUID.randomUUID(), EMAIL, hasher.hash(EMAIL), NOW.minus(Duration.ofDays(3)),
                NOW.minus(Duration.ofDays(3)), WaitlistConsentText.CURRENT_VERSION, null, null, null, "unit-test",
                "en", status, "earlier-verification-hash", "earlier-withdraw-hash", expiresAt, sentAt,
                null, resendCount, 7L, null, null, "ip", null, NOW.minus(Duration.ofDays(3)));
    }

    private static SubmitWaitlistCommand validSubmit() {
        return new SubmitWaitlistCommand(EMAIL, NOW.minusSeconds(30), true, WaitlistConsentText.CURRENT_VERSION,
                null, null, null, "unit-test", "en", "127.0.0.1", "unit-test-agent");
    }
}
