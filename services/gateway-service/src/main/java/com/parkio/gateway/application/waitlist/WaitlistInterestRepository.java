package com.parkio.gateway.application.waitlist;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.UUID;

public interface WaitlistInterestRepository {

    /**
     * @param confirmationQueuedAt since when the row waits for its confirmation mail, or {@code null} when the
     *     caller sends it right away
     * @return true when a new pending row was inserted
     */
    boolean insertPendingIfAbsent(WaitlistInterest interest, Instant confirmationQueuedAt);

    /** Lets a pending row wait for a confirmation mail; one that waits already keeps its place. */
    void queueConfirmation(String emailHash, Instant queuedAt);

    /** Whether the turn of a row that waits has come. */
    boolean hasQueuedConfirmations(Instant now);

    long countQueuedConfirmations();

    /** The pending rows whose turn for a confirmation mail has come, the longest waiting first. */
    List<WaitlistInterest> findQueuedConfirmations(Instant now, int limit);

    /** Takes a row that waits out of the others' way: its turn comes again at {@code nextTry}. */
    void postponeConfirmation(String emailHash, Instant nextTry);

    /** Ends the wait of a row without a mail. */
    void dropQueuedConfirmation(String emailHash);

    Optional<WaitlistInterest> findById(UUID id);

    Optional<WaitlistInterest> findByEmailHash(String emailHash);

    /**
     * Rewrites identity digests for a row matched under a previous email secret (CL-N08).
     * Returns true when the row was updated from {@code fromEmailHash} to {@code toEmailHash}.
     */
    boolean rehashEmailIdentity(String fromEmailHash, String toEmailHash, String toIpHash, String toUserAgentHash);

    Optional<WaitlistInterest> findByVerificationTokenHash(String tokenHash);

    Optional<WaitlistInterest> findByWithdrawTokenHash(String tokenHash);

    boolean confirmByTokenHash(String tokenHash, Instant now);

    boolean withdrawByTokenHash(String tokenHash, Instant now);

    /** Does to the row what {@link #withdrawByTokenHash} does; false when it is unknown or already withdrawn. */
    boolean withdrawById(UUID id, Instant now);

    /**
     * Atomically claim a pending resend by CAS on {@code verification_claim_version}
     * and the resend cooldown. On win: rotates tokens, increments the claim version,
     * records {@code verification_claimed_at}, leaves sent_at/resend_count unchanged so
     * failed delivery stays retryable. Loser returns empty and must not send.
     *
     * @param claimedAt timestamp written on a winning claim
     * @param cooldownElapsedBefore claim succeeds only when both {@code verification_sent_at}
     *     and {@code verification_claimed_at} are null or {@code <=} this instant
     * @return the new claim version when this caller won; empty when the CAS lost
     */
    OptionalLong claimPendingVerification(
            String emailHash,
            long expectedClaimVersion,
            String verificationTokenHash,
            String withdrawTokenHash,
            Instant expiresAt,
            Instant claimedAt,
            Instant cooldownElapsedBefore);

    /**
     * Records a successful outbound confirmation attempt bound to the winning claim.
     * A stale claim (superseded by a newer claim) updates zero rows and returns false.
     * {@code resend_count} is advanced with {@code GREATEST} so overlapping completions
     * cannot hold the counter back. The row does not wait for a mail any longer.
     */
    boolean markVerificationSent(String emailHash, long claimVersion, Instant sentAt, int resendCount);

    /**
     * Clears {@code verification_claimed_at} for a claim whose delivery failed, so cooldown
     * is not anchored on an abandoned in-flight claim. Returns false when the claim version
     * no longer matches (superseded by a newer resend).
     */
    boolean releaseFailedVerificationClaim(String emailHash, long claimVersion);

    /**
     * Like {@link #releaseFailedVerificationClaim} for a resend: also puts back the token hashes
     * and expiry the row had before the claim rotated them, so the link already delivered keeps
     * working when the new one could not be sent. Returns false when the claim was superseded.
     */
    boolean restoreFailedVerificationClaim(String emailHash, long claimVersion, String verificationTokenHash,
                                           String withdrawTokenHash, Instant verificationExpiresAt);

    /** Confirmed subscriptions whose confirmation time lies in {@code [confirmedFrom, confirmedTo)}. */
    long countConfirmedForExport(Instant confirmedFrom, Instant confirmedTo);

    /**
     * The next page of confirmed subscriptions in {@code [confirmedFrom, confirmedTo)}, ordered by
     * confirmation time then id, strictly after {@code after} ({@code null} for the first page).
     */
    List<WaitlistExportRow> exportConfirmedPage(Instant confirmedFrom, Instant confirmedTo,
                                                WaitlistExportCursor after, int limit);

    WaitlistAdminCounts countByStatus();

    long countConfirmed();

    /** Confirmed subscribers with {@code confirmed_at >= sinceInclusive}. */
    long countConfirmedSince(Instant sinceInclusive);

    WaitlistAdminPage findAdminPage(
            WaitlistStatus status,
            Instant createdFrom,
            Instant createdTo,
            int page,
            int size);
}
