package com.parkio.gateway.application.waitlist;

import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionOperations;
import reactor.core.publisher.Mono;
import reactor.core.scheduler.Schedulers;

/**
 * Takes an entry off the waiting list for a person who asks by mail or lost their own link: an administrator
 * finds the entry by its address and removes it by its id. The removal does to the row what the person's link
 * does and leaves an audit row; it sends no mail. The address is written to no log line and no audit row.
 */
@Service
public class WaitlistAdminRemovalService {

    private static final Logger log = LoggerFactory.getLogger(WaitlistAdminRemovalService.class);

    private final WaitlistInterestRepository repository;
    private final WaitlistAdminActionRepository actions;
    private final WaitlistHasher hasher;
    private final TransactionOperations transactions;
    private final Clock clock;

    public WaitlistAdminRemovalService(
            WaitlistInterestRepository repository,
            WaitlistAdminActionRepository actions,
            WaitlistHasher hasher,
            TransactionOperations transactions,
            Clock clock) {
        this.repository = repository;
        this.actions = actions;
        this.hasher = hasher;
        this.transactions = transactions;
        this.clock = clock;
    }

    /** The entry that holds this address now. One that was withdrawn no longer holds it, so it is not found. */
    public Mono<Optional<WaitlistAdminEntry>> findByAddress(String address, UUID actorUserId) {
        return Mono.fromCallable(() -> {
                    String email = WaitlistApplicationService.normalizeEmail(address);
                    // Under a new hash secret, an entry may still carry the digest of the previous one.
                    Optional<WaitlistAdminEntry> entry = hasher.hashCandidates(email).stream()
                            .map(repository::findByEmailHash)
                            .flatMap(Optional::stream)
                            .findFirst()
                            .map(WaitlistAdminRemovalService::toAdminEntry);
                    log.info("Waitlist lookup by address; actorUserId={}, rows={}", actorUserId,
                            entry.isPresent() ? 1 : 0);
                    return entry;
                })
                .subscribeOn(Schedulers.boundedElastic());
    }

    /**
     * Removes the entry and records who did it, both or neither. Of two administrators at the same time one
     * removes it; the other is told that it was already gone.
     */
    public Mono<Void> withdraw(UUID entryId, UUID actorUserId, String correlationId) {
        return Mono.fromRunnable(() -> {
                    transactions.executeWithoutResult(tx -> {
                        Instant now = clock.instant();
                        if (!repository.withdrawById(entryId, now)) {
                            throw repository.findById(entryId).isPresent()
                                    ? new WaitlistEntryAlreadyWithdrawnException()
                                    : new WaitlistEntryNotFoundException();
                        }
                        actions.recordWithdrawal(entryId, actorUserId, correlationId, now);
                    });
                    log.info("Waitlist entry taken off the list; actorUserId={}, entryId={}", actorUserId, entryId);
                })
                .subscribeOn(Schedulers.boundedElastic())
                .then();
    }

    private static WaitlistAdminEntry toAdminEntry(WaitlistInterest interest) {
        return new WaitlistAdminEntry(
                interest.id(),
                interest.email(),
                interest.fullName(),
                interest.status(),
                interest.locale(),
                interest.source(),
                interest.createdAt(),
                interest.confirmedAt(),
                interest.withdrawnAt(),
                interest.consentTimestamp(),
                interest.consentTextVersion());
    }
}
