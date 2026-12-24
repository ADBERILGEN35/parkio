package com.parkio.gateway.application.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistEmailDeliveryException.Outcome;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionOperations;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
import reactor.core.scheduler.Schedulers;

@Service
public class WaitlistApplicationService {

    private static final Logger log = LoggerFactory.getLogger(WaitlistApplicationService.class);
    private static final SecureRandom SECURE_RANDOM = new SecureRandom();
    /** Rows per export query; with the keyset this bounds what one export holds in memory. */
    static final int EXPORT_PAGE_SIZE = 1_000;
    /** Waiting confirmations that one run looks at; the others follow in the next runs. */
    static final int QUEUE_BATCH_SIZE = 100;
    /** Mails that fail for a reason of their own before a run stops. More than one, so that the others get theirs. */
    private static final int QUEUE_MAX_FAILURES = 3;
    /** When such a mail is tried again. Nobody waits for it meanwhile, neither in the queue nor who signs up. */
    private static final Duration QUEUE_RETRY_AFTER = Duration.ofHours(1);

    private final WaitlistInterestRepository repository;
    private final WaitlistHasher hasher;
    private final WaitlistRateLimiter rateLimiter;
    private final WaitlistEmailSender emailSender;
    private final WaitlistMailBudget mailBudget;
    private final WaitlistProperties properties;
    private final WaitlistOpsNotifier opsNotifier;
    private final TransactionOperations transactions;
    private final Clock clock;

    public WaitlistApplicationService(
            WaitlistInterestRepository repository,
            WaitlistHasher hasher,
            WaitlistRateLimiter rateLimiter,
            WaitlistEmailSender emailSender,
            WaitlistMailBudget mailBudget,
            WaitlistProperties properties,
            WaitlistOpsNotifier opsNotifier,
            TransactionOperations transactions,
            Clock clock) {
        this.repository = repository;
        this.hasher = hasher;
        this.rateLimiter = rateLimiter;
        this.emailSender = emailSender;
        this.mailBudget = mailBudget;
        this.properties = properties;
        this.opsNotifier = opsNotifier;
        this.transactions = transactions;
        this.clock = clock;
    }

    public Mono<Void> submit(SubmitWaitlistCommand command) {
        if (!properties.isAdmissionsEnabled()) {
            return Mono.error(new WaitlistAdmissionsDisabledException("WAITLIST_ADMISSIONS_DISABLED"));
        }
        Instant now = clock.instant();
        Instant clientConsentAt;
        try {
            clientConsentAt = requireClientConsentTimestamp(command.consentTimestamp(), now);
        } catch (WaitlistConsentTimestampException ex) {
            return Mono.error(ex);
        }
        String fullName;
        try {
            fullName = WaitlistFullName.requireOrOptional(command.fullName(), properties.isFullNameRequired());
        } catch (WaitlistFullNameException ex) {
            return Mono.error(ex);
        }
        String consentTextVersion;
        try {
            consentTextVersion = requireConsent(command.consent(), command.consentTextVersion());
        } catch (WaitlistConsentException ex) {
            return Mono.error(ex);
        }
        String email = normalizeEmail(command.email());
        String locale = normalizeLocale(command.locale());
        String city = normalizeOptional(command.city());
        String role = normalizeOptional(command.role());
        String userAgent = normalizeOptional(command.userAgent());
        String emailHash = hasher.hash(email);
        String ipHash = hasher.hash(command.clientIp() == null ? "unknown" : command.clientIp());
        String userAgentHash = userAgent == null ? null : hasher.hash(userAgent);
        String verificationToken = newToken();
        String withdrawToken = newToken();
        // verification_sent_at stays null until outbound delivery succeeds so failed
        // first sends are immediately retryable (not blocked by resend cooldown).
        // consent_timestamp = server receipt (authoritative). clientConsentTimestamp =
        // skew-validated browser assertion preserved separately.
        WaitlistInterest interest = new WaitlistInterest(
                UUID.randomUUID(),
                email,
                emailHash,
                now,
                clientConsentAt,
                consentTextVersion,
                fullName,
                city,
                role,
                command.source(),
                locale,
                WaitlistStatus.PENDING,
                hasher.hashToken(verificationToken),
                hasher.hashToken(withdrawToken),
                now.plus(properties.getTokenTtl()),
                null,
                null,
                0,
                0L,
                null,
                null,
                ipHash,
                userAgentHash,
                now);
        // The limit first, and every database call off the event loop: a slow or unreachable
        // database must not stall the threads that serve the whole API, and a flood that is over
        // the limit must not reach the database at all.
        return rateLimiter.check(ipHash, emailHash)
                .then(Mono.fromCallable(() -> {
                            // During hash rotation an existing row may still use the previous secret's
                            // digest. Look that up before insert so we never create a second row.
                            Optional<WaitlistInterest> existing = findByAnyEmailHash(email);
                            if (existing.isPresent()) {
                                maybeResendPending(existing.get().emailHash(), email);
                                return true;
                            }
                            Optional<WaitlistMailBudget.Place> place = placeForConfirmation();
                            if (!repository.insertPendingIfAbsent(interest, place.isPresent() ? null : now)) {
                                place.ifPresent(WaitlistMailBudget.Place::giveBack);
                                maybeResendPending(emailHash, email);
                                return true;
                            }
                            if (place.isPresent()) {
                                deliverConfirmation(email, verificationToken, withdrawToken, locale, emailHash, 0L, 0,
                                        null, place.get(), false);
                            } else {
                                logQueued(emailHash);
                            }
                            return true;
                        })
                        .subscribeOn(Schedulers.boundedElastic()))
                .then();
    }

    /**
     * CL-F18: the subscriber's consent and the version of the text they saw. An explicit
     * {@code consent=false} is refused in every mode, and a version that is not registered in
     * {@link WaitlistConsentText} is refused in every mode. With {@code consent-required} (the
     * default) the submission must carry {@code consent=true} and a registered version. In
     * compatibility mode ({@code consent-required=false}, for the window between a gateway deploy
     * and the marketing deploy that sends the fields) a submission without them is accepted and
     * recorded as {@link WaitlistConsentText#UNVERSIONED_CLIENT}, never as a registered version.
     */
    String requireConsent(Boolean consent, String consentTextVersion) {
        if (Boolean.FALSE.equals(consent)) {
            throw new WaitlistConsentException("WAITLIST_CONSENT_REQUIRED");
        }
        boolean hasVersion = consentTextVersion != null && !consentTextVersion.isBlank();
        if (hasVersion && !WaitlistConsentText.isKnownVersion(consentTextVersion)) {
            throw new WaitlistConsentException("WAITLIST_CONSENT_VERSION_INVALID");
        }
        if (properties.isConsentRequired()) {
            if (!Boolean.TRUE.equals(consent)) {
                throw new WaitlistConsentException("WAITLIST_CONSENT_REQUIRED");
            }
            if (!hasVersion) {
                throw new WaitlistConsentException("WAITLIST_CONSENT_VERSION_INVALID");
            }
            return consentTextVersion;
        }
        if (Boolean.TRUE.equals(consent) && hasVersion) {
            return consentTextVersion;
        }
        return WaitlistConsentText.UNVERSIONED_CLIENT;
    }

    /**
     * Validates client-asserted consent event time against gateway UTC with a
     * documented bounded skew window. Does not silently rewrite the client value.
     */
    Instant requireClientConsentTimestamp(Instant clientConsentAt, Instant now) {
        if (clientConsentAt == null) {
            throw new WaitlistConsentTimestampException("WAITLIST_CONSENT_TIMESTAMP_INVALID");
        }
        Instant earliest = now.minus(properties.getConsentMaxPastAge());
        Instant latest = now.plus(properties.getConsentMaxFutureSkew());
        if (clientConsentAt.isBefore(earliest) || clientConsentAt.isAfter(latest)) {
            throw new WaitlistConsentTimestampException("WAITLIST_CONSENT_TIMESTAMP_INVALID");
        }
        return clientConsentAt;
    }

    /**
     * {@link #confirm(String)} behind a per-client limit. The token itself is the guard (a random
     * 256-bit value), so the limit only keeps one client from spending the database: when the
     * limiter cannot be reached the confirmation goes ahead.
     */
    public Mono<Void> confirm(String rawToken, String clientIp) {
        return tokenAttempt(clientIp).then(confirm(rawToken));
    }

    /** {@link #withdraw(String)} behind the same per-client limit as {@link #confirm(String, String)}. */
    public Mono<Void> withdraw(String rawToken, String clientIp) {
        return tokenAttempt(clientIp).then(withdraw(rawToken));
    }

    private Mono<Void> tokenAttempt(String clientIp) {
        String ipHash = hasher.hash(clientIp == null ? "unknown" : clientIp);
        return rateLimiter.checkTokenAttempt(ipHash)
                .onErrorResume(ex -> !(ex instanceof WaitlistRateLimitExceededException), ex -> {
                    log.warn("Waitlist token limit could not be checked; the request goes ahead");
                    return Mono.empty();
                });
    }

    public Mono<Void> confirm(String rawToken) {
        // Confirmation remains available during containment so already-issued tokens
        // can complete double opt-in. No new outbound email is sent here.
        return Mono.fromCallable(() -> {
                    String raw = requireToken(rawToken);
                    Instant now = clock.instant();
                    for (String tokenHash : hasher.hashTokenCandidates(raw)) {
                        // The ops notification row commits atomically with the PENDING -> CONFIRMED
                        // transition, so rolled-back or idempotent repeat confirms emit nothing.
                        Boolean transitioned = transactions.execute(tx -> {
                            if (!repository.confirmByTokenHash(tokenHash, now)) {
                                return false;
                            }
                            repository.findByVerificationTokenHash(tokenHash)
                                    .ifPresent(row -> opsNotifier.subscriptionConfirmed(row.id(), now));
                            return true;
                        });
                        if (Boolean.TRUE.equals(transitioned)) {
                            return true;
                        }
                        Optional<WaitlistInterest> byVerify = repository.findByVerificationTokenHash(tokenHash);
                        if (byVerify.isPresent() && byVerify.get().status() == WaitlistStatus.CONFIRMED) {
                            return true;
                        }
                    }
                    return false;
                })
                .subscribeOn(Schedulers.boundedElastic())
                .flatMap(ok -> Boolean.TRUE.equals(ok)
                        ? Mono.empty()
                        : Mono.error(new WaitlistTokenException("WAITLIST_TOKEN_INVALID")));
    }

    public Mono<Void> withdraw(String rawToken) {
        // Withdrawal remains available during admissions containment so existing
        // subscribers can leave. Withdrawal notice email may still be attempted;
        // provider failures are logged without revealing subscriber PII and do not
        // roll back the withdrawal.
        return Mono.fromCallable(() -> {
                    String raw = requireToken(rawToken);
                    Instant now = clock.instant();
                    for (String tokenHash : hasher.hashTokenCandidates(raw)) {
                        Optional<WaitlistInterest> before = repository.findByWithdrawTokenHash(tokenHash);
                        boolean withdrawn = repository.withdrawByTokenHash(tokenHash, now);
                        if (withdrawn && before.isPresent()) {
                            sendWithdrawalNotice(before.get());
                            return true;
                        }
                        // Pressed again, a reopened mail or a repeat after a lost answer: the row left the
                        // list before (or just now, in a request at the same time). The notice went out then.
                        if (repository.findByWithdrawTokenHash(tokenHash)
                                .filter(row -> row.status() == WaitlistStatus.WITHDRAWN).isPresent()) {
                            return true;
                        }
                    }
                    return false;
                })
                .subscribeOn(Schedulers.boundedElastic())
                .flatMap(ok -> Boolean.TRUE.equals(ok)
                        ? Mono.empty()
                        : Mono.error(new WaitlistTokenException("WAITLIST_TOKEN_INVALID")));
    }

    /**
     * Best effort. The row has just lost its address, so a notice cannot wait for a later day: above the day's
     * number of mails it is left out.
     */
    private void sendWithdrawalNotice(WaitlistInterest left) {
        try {
            Optional<WaitlistMailBudget.Place> place = mailBudget.take();
            if (place.isEmpty()) {
                log.info("Waitlist withdrawal notice left out, today's mails are used up; emailHash={}",
                        left.emailHash());
                return;
            }
            sendCounted(place.get(), () -> emailSender.sendWithdrawalNotice(left.email(), left.locale()));
        } catch (RuntimeException ex) {
            log.warn("Waitlist withdrawal notice delivery failed; emailHash={}", left.emailHash());
        }
    }

    public Mono<Void> resend(String emailRaw, String clientIp) {
        if (!properties.isAdmissionsEnabled()) {
            return Mono.error(new WaitlistAdmissionsDisabledException("WAITLIST_ADMISSIONS_DISABLED"));
        }
        String email = normalizeEmail(emailRaw);
        String emailHash = hasher.hash(email);
        String ipHash = hasher.hash(clientIp == null ? "unknown" : clientIp);
        return rateLimiter.check(ipHash, emailHash)
                .then(Mono.fromCallable(() -> {
                            String storedEmailHash =
                                    findByAnyEmailHash(email).map(WaitlistInterest::emailHash).orElse(emailHash);
                            resendPendingWithoutRevealingIt(storedEmailHash, email);
                            return true;
                        })
                        .subscribeOn(Schedulers.boundedElastic()))
                .then();
    }

    /**
     * Resend answers 202 whether or not a PENDING row exists (CL-F14.3). Only an
     * existing PENDING row reaches the provider, so a delivery failure must not turn
     * into a 503 here: that would tell the caller the address is subscribed. The
     * failure stays visible to operators through the WARN log in
     * {@link #deliverConfirmation}, and the row stays unsent, so the next resend or
     * submit retries the delivery straight away.
     */
    private void resendPendingWithoutRevealingIt(String emailHash, String email) {
        try {
            maybeResendPending(emailHash, email);
        } catch (WaitlistEmailDeliveryException ex) {
            log.warn("Waitlist resend answered 202 after a failed confirmation delivery; emailHash={}", emailHash);
        }
    }

    /**
     * Confirmed subscriptions whose confirmation time lies in {@code [confirmedFrom, confirmedTo)},
     * at most {@code parkio.waitlist.export.max-rows} of them. The match is counted first, so the
     * caller can report truncation before streaming; the count and the pages are separate reads,
     * so a row confirmed while the export runs can be streamed although it was not counted, and a
     * row withdrawn meanwhile can be counted but not streamed. The
     * rows come one keyset page at a time without a database cursor. Memory does not grow with
     * the matching volume, but it is not one page either: the HTTP layer prefetches a bounded
     * number of buffers (Reactor Netty asks for up to 128 pages), and at the default cap of 50,000
     * rows the whole export is 50 pages.
     */
    public Mono<WaitlistExport> export(Instant confirmedFrom, Instant confirmedTo) {
        int limit = properties.getExport().getMaxRows();
        return Mono.fromCallable(() -> repository.countConfirmedForExport(confirmedFrom, confirmedTo))
                .subscribeOn(Schedulers.boundedElastic())
                .map(matching -> new WaitlistExport(matching, limit, exportPages(confirmedFrom, confirmedTo, limit)));
    }

    private Flux<List<WaitlistExportRow>> exportPages(Instant confirmedFrom, Instant confirmedTo, int limit) {
        return Flux.<List<WaitlistExportRow>, ExportProgress>generate(
                        () -> new ExportProgress(null, 0),
                        (progress, sink) -> {
                            int wanted = Math.min(EXPORT_PAGE_SIZE, limit - progress.emitted());
                            if (wanted <= 0) {
                                sink.complete();
                                return progress;
                            }
                            List<WaitlistExportRow> page =
                                    repository.exportConfirmedPage(confirmedFrom, confirmedTo, progress.after(), wanted);
                            if (page.isEmpty()) {
                                sink.complete();
                                return progress;
                            }
                            sink.next(page);
                            WaitlistExportRow last = page.get(page.size() - 1);
                            return new ExportProgress(new WaitlistExportCursor(last.confirmedAt(), last.id()),
                                    progress.emitted() + page.size());
                        })
                .subscribeOn(Schedulers.boundedElastic());
    }

    private record ExportProgress(WaitlistExportCursor after, int emitted) {
    }

    public Mono<WaitlistAdminCounts> adminCounts() {
        return Mono.fromCallable(repository::countByStatus)
                .subscribeOn(Schedulers.boundedElastic());
    }

    public Mono<WaitlistAdminPage> adminList(
            WaitlistStatus status,
            Instant createdFrom,
            Instant createdTo,
            int page,
            int size) {
        return Mono.fromCallable(() -> repository.findAdminPage(status, createdFrom, createdTo, page, size))
                .subscribeOn(Schedulers.boundedElastic());
    }

    /** Resolve a row under the current or previous hash secret (rotation dual-accept). */
    private Optional<WaitlistInterest> findByAnyEmailHash(String email) {
        String currentHash = hasher.hash(email);
        for (String candidate : hasher.hashCandidates(email)) {
            Optional<WaitlistInterest> found = repository.findByEmailHash(candidate);
            if (found.isPresent()) {
                WaitlistInterest row = found.get();
                if (!currentHash.equals(row.emailHash()) && !row.emailHash().startsWith("withdrawn-")) {
                    // CL-N08: migrate identity digests to the current email secret on contact.
                    String ipHash = row.ipHash();
                    String uaHash = row.userAgentHash();
                    repository.rehashEmailIdentity(row.emailHash(), currentHash, ipHash, uaHash);
                    return repository.findByEmailHash(currentHash).or(() -> Optional.of(row));
                }
                return found;
            }
        }
        return Optional.empty();
    }

    private void maybeResendPending(String emailHash, String email) {
        Optional<WaitlistInterest> existing = repository.findByEmailHash(emailHash);
        if (existing.isEmpty() || existing.get().status() != WaitlistStatus.PENDING) {
            return;
        }
        WaitlistInterest row = existing.get();
        Instant now = clock.instant();
        // The resend budget limits mails while a link is still usable. Once the last link has
        // expired the address must be able to get a new one, or it could never join again.
        boolean linkExpired = row.verificationExpiresAt() != null && !row.verificationExpiresAt().isAfter(now);
        if (!linkExpired && row.resendCount() >= properties.getMaxResends()) {
            return;
        }
        Instant lastActivity = laterInstant(row.verificationSentAt(), row.verificationClaimedAt());
        if (lastActivity != null
                && lastActivity.plus(properties.getResendCooldown()).isAfter(now)) {
            return;
        }
        Optional<WaitlistMailBudget.Place> place = placeForConfirmation();
        if (place.isEmpty()) {
            // The row keeps its tokens, so a link that the person already has works until the new mail goes out.
            repository.queueConfirmation(emailHash, now);
            logQueued(emailHash);
            return;
        }
        sendNewLinks(row, email, place.get(), false);
    }

    /** Nobody overtakes: while others wait for their confirmation mail, the next one joins them. */
    private Optional<WaitlistMailBudget.Place> placeForConfirmation() {
        return repository.hasQueuedConfirmations(clock.instant()) ? Optional.empty() : mailBudget.take();
    }

    private static void logQueued(String emailHash) {
        log.info("Waitlist confirmation waits, today's mails are used up; emailHash={}", emailHash);
    }

    /**
     * Sends the confirmation mails that wait, the longest waiting first, as far as today's number allows.
     *
     * @return how many went out
     */
    public int sendQueuedConfirmations() {
        if (!properties.isAdmissionsEnabled()) {
            return 0;
        }
        int sent = 0;
        int failed = 0;
        for (WaitlistInterest row : repository.findQueuedConfirmations(clock.instant(), QUEUE_BATCH_SIZE)) {
            Optional<WaitlistMailBudget.Place> place = mailBudget.take();
            if (place.isEmpty()) {
                break;
            }
            try {
                if (sendNewLinks(row, row.email(), place.get(), true)) {
                    sent++;
                }
            } catch (WaitlistEmailDeliveryException ex) {
                if (ex.outcome() == Outcome.NOT_ACCEPTED) {
                    repository.dropQueuedConfirmation(row.emailHash());
                    log.warn("Waitlist confirmation given up, the provider does not accept the mail; emailHash={}",
                            row.emailHash());
                } else if (ex.outcome() == Outcome.FAILED) {
                    repository.postponeConfirmation(row.emailHash(), clock.instant().plus(QUEUE_RETRY_AFTER));
                    if (++failed == QUEUE_MAX_FAILURES) {
                        break;
                    }
                } else {
                    // The next mail would meet the same provider, so the next run goes on, in the same order.
                    break;
                }
            }
        }
        return sent;
    }

    /** @return false when another request took the row first, so that nothing was sent here */
    private boolean sendNewLinks(
            WaitlistInterest row, String email, WaitlistMailBudget.Place place, boolean fromTheQueue) {
        String emailHash = row.emailHash();
        Instant now = clock.instant();
        String verificationToken = newToken();
        String withdrawToken = newToken();
        int nextResendCount = row.resendCount() + (row.verificationSentAt() == null ? 0 : 1);
        // Atomic claim (CAS on verification_claim_version + cooldown vs claimed_at/sent_at)
        // before provider I/O; loser does not send. Mark sent only after delivery so failures
        // remain retryable under the same claim.
        var claimed = repository.claimPendingVerification(
                emailHash,
                row.verificationClaimVersion(),
                hasher.hashToken(verificationToken),
                hasher.hashToken(withdrawToken),
                now.plus(properties.getTokenTtl()),
                now,
                now.minus(properties.getResendCooldown()));
        if (claimed.isEmpty()) {
            place.giveBack();
            return false;
        }
        deliverConfirmation(
                email,
                verificationToken,
                withdrawToken,
                row.locale(),
                emailHash,
                claimed.getAsLong(),
                nextResendCount,
                row,
                place,
                fromTheQueue);
        return true;
    }

    /** Sends a counted mail; one that certainly did not go out does not count. */
    private static void sendCounted(WaitlistMailBudget.Place place, Runnable send) {
        try {
            send.run();
        } catch (RuntimeException ex) {
            if (deliveryFailure(ex).outcome() != Outcome.UNCLEAR) {
                place.giveBack();
            }
            throw ex;
        }
    }

    /** The sender tells what the provider did in its own exception, so any other one came before the mail. */
    private static WaitlistEmailDeliveryException deliveryFailure(RuntimeException ex) {
        return ex instanceof WaitlistEmailDeliveryException failure
                ? failure
                : new WaitlistEmailDeliveryException("WAITLIST_EMAIL_DELIVERY_FAILED", ex, Outcome.FAILED);
    }

    /**
     * {@code previous} is the row as it was before a resend rotated its tokens, or {@code null} for a new row. When
     * the new mail cannot be delivered its links are restored, so the link the person already has keeps working.
     * A mail of the queue without a clear answer counts as sent: nobody pressed a button, so the job would send it
     * again in every run, each time with other links.
     */
    private void deliverConfirmation(
            String email,
            String verificationToken,
            String withdrawToken,
            String locale,
            String emailHash,
            long claimVersion,
            int resendCountAfterSuccess,
            WaitlistInterest previous,
            WaitlistMailBudget.Place place,
            boolean fromTheQueue) {
        try {
            sendCounted(place, () -> emailSender.sendConfirmation(email, verificationToken, withdrawToken, locale));
        } catch (RuntimeException ex) {
            WaitlistEmailDeliveryException failure = deliveryFailure(ex);
            if (fromTheQueue && failure.outcome() == Outcome.UNCLEAR) {
                log.warn("Waitlist confirmation got no clear answer and counts as sent; emailHash={}", emailHash);
                repository.markVerificationSent(emailHash, claimVersion, clock.instant(), resendCountAfterSuccess);
                throw failure;
            }
            log.warn("Waitlist confirmation delivery failed after durable write; emailHash={}", emailHash);
            try {
                boolean released = previous == null
                        ? repository.releaseFailedVerificationClaim(emailHash, claimVersion)
                        : repository.restoreFailedVerificationClaim(emailHash, claimVersion,
                                previous.verificationTokenHash(), previous.withdrawTokenHash(),
                                previous.verificationExpiresAt());
                if (!released) {
                    log.warn(
                            "Waitlist confirmation delivery failed but claim was superseded; emailHash={}",
                            emailHash);
                }
            } catch (RuntimeException releaseEx) {
                ex.addSuppressed(releaseEx);
            }
            throw failure;
        }
        // Provider succeeded: bookkeeping failures must not release the claim or report delivery
        // failure (that would trigger a second outbound email on retry).
        boolean completed = repository.markVerificationSent(
                emailHash, claimVersion, clock.instant(), resendCountAfterSuccess);
        if (!completed) {
            log.warn(
                    "Waitlist confirmation delivery succeeded but claim was superseded; emailHash={}",
                    emailHash);
        }
    }


    private static Instant laterInstant(Instant a, Instant b) {
        if (a == null) {
            return b;
        }
        if (b == null) {
            return a;
        }
        return a.isAfter(b) ? a : b;
    }

    private static String requireToken(String rawToken) {
        if (rawToken == null || rawToken.isBlank() || rawToken.length() > 256) {
            throw new WaitlistTokenException("WAITLIST_TOKEN_INVALID");
        }
        return rawToken.trim();
    }

    private static String newToken() {
        byte[] bytes = new byte[32];
        SECURE_RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private static String normalizeEmail(String email) {
        return email.trim().toLowerCase(Locale.ROOT);
    }

    private static String normalizeLocale(String locale) {
        if (locale == null || locale.isBlank()) {
            return "tr";
        }
        String normalized = locale.trim().toLowerCase(Locale.ROOT);
        return "en".equals(normalized) ? "en" : "tr";
    }

    private static String normalizeOptional(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }
}
