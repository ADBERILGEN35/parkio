package com.parkio.media.application;

import com.parkio.media.application.port.ErasureAckOutbox;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.application.port.MediaStoragePort.StoredVersion;
import com.parkio.media.domain.event.UserErasureAcknowledgedEvent;
import com.parkio.media.domain.event.UserErasureRestoreAcknowledgedEvent;
import com.parkio.media.infrastructure.persistence.MediaErasureJobStore;
import com.parkio.media.infrastructure.persistence.MediaErasureJobStore.Job;
import com.parkio.media.infrastructure.persistence.MediaErasureJobStore.ObjectWrite;
import com.parkio.media.infrastructure.persistence.MediaErasureJobStore.RestoreBinding;
import com.parkio.media.infrastructure.persistence.MediaErasureJobStore.StoredMedia;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Phase 2 of media account erasure (docs/architecture/erasure-ack-outbox-contract.md).
 *
 * <p>Each attempt claims the job (token + lease) and works outside any database transaction: for
 * each media row of the user, soft-deleted ones included, it lists the stored versions and delete
 * markers of exactly the keys that row names (the photo and its small copy) one page at a time,
 * removes each by version id, and requires a fresh listing to be empty before a short transaction
 * deletes that row and its validation results; with every row gone it empties the owner key
 * namespace, where earlier versions stored every object, the same way. A delete call that returns
 * normally is not taken as proof: a version listed again after its delete fails the attempt.
 *
 * <p>The key of a newer object does not tell whose it is. Only its row, or its recorded write
 * (below), leads to it, so neither may go before the object is confirmed gone.
 *
 * <p>The attempt checks its deadline ({@code attempt-budget-ms}) before every storage call: one
 * delete, or one listing request (an exact-key lookup adds a HEAD when it lists nothing), each
 * request bounded by the storage call timeout. It therefore ends within two call timeouts after
 * the budget, leaving the remaining work pending and durable. The lease must outlast that
 * (checked at startup).
 *
 * <p>Recorded object writes of the user ({@code media_object_writes}, V16) are settled next, all
 * of them, a batch at a time. An upload records its PUT before sending it, and the storage client
 * transmits that PUT once; a PUT whose outcome is unknown may still be applied by the store at any
 * later time, and no documented bound limits when. Such a write is settled only once its object
 * (a version, not a delete marker) has been observed and removed: until then the job stays
 * pending, records why, and is retried with backoff. Every observation is committed before the
 * object it saw is removed, in the namespace sweep as here, so a failure or restart in between
 * never loses it. A write the store confirmed is settled once its object is confirmed gone.
 *
 * <p>The SUCCESS ACK is queued in one transaction that first takes the owner's erasure fence
 * exclusively (no media write transaction of the owner can be open or admitted), then requires
 * the claim to be held and unexpired (an expired or reclaimed claim never finalizes), re-checks
 * that the owner has no media row and no recorded object write, deletes late idempotency records
 * and the job, and appends the ACK. Every failed attempt is recorded on the job (attempts, last
 * error, backoff); the scheduled poll claims due jobs and jobs whose claim expired.
 */
@Component
public class MediaObjectErasureWorker {

    /** Result of one processing attempt. */
    public enum Outcome {
        /** Every object confirmed gone; the SUCCESS ACK is queued and the job deleted. */
        ACK_QUEUED,
        /** Something is not confirmed yet, the attempt failed, or another attempt holds the job. */
        RETRY_SCHEDULED,
        /** The job does not exist (finished, or never opened). */
        NOT_PENDING
    }

    private enum Progress { CONFIRMED_ABSENT, BUDGET_SPENT }

    /** Result of settling one recorded object write. */
    private enum WriteProgress { SETTLED, OUTCOME_UNKNOWN, BUDGET_SPENT }

    /** Recorded writes read per database query; an attempt goes through every batch. */
    static final int WRITE_BATCH = 100;

    /** Time the lease keeps for the database work after the last storage call. */
    static final Duration COMPLETION_MARGIN = Duration.ofSeconds(10);

    private static final Logger log = LoggerFactory.getLogger(MediaObjectErasureWorker.class);

    private final MediaErasureJobStore jobs;
    private final MediaStoragePort storage;
    private final ErasureAckOutbox ackOutbox;
    private final TransactionTemplate tx;
    private final Clock clock;
    private final boolean schedulingEnabled;
    private final int batchSize;
    private final Duration lease;
    private final Duration baseBackoff;
    private final Duration maxBackoff;
    private final Duration attemptBudget;
    private final Counter objectFailures;
    private final Counter attemptFailures;
    private final Counter budgetStops;

    public MediaObjectErasureWorker(
            MediaErasureJobStore jobs,
            MediaStoragePort storage,
            ErasureAckOutbox ackOutbox,
            PlatformTransactionManager transactionManager,
            Clock clock,
            MeterRegistry registry,
            boolean schedulingEnabled,
            int batchSize,
            long leaseMs,
            long baseBackoffMs,
            long maxBackoffMs,
            long attemptBudgetMs) {
        this(jobs, storage, ackOutbox, transactionManager, clock, registry, schedulingEnabled, batchSize, leaseMs,
                baseBackoffMs, maxBackoffMs, attemptBudgetMs, Duration.ofSeconds(15));
    }

    @Autowired
    public MediaObjectErasureWorker(
            MediaErasureJobStore jobs,
            MediaStoragePort storage,
            ErasureAckOutbox ackOutbox,
            PlatformTransactionManager transactionManager,
            Clock clock,
            MeterRegistry registry,
            @Value("${parkio.media.erasure-worker.enabled:true}") boolean schedulingEnabled,
            @Value("${parkio.media.erasure-worker.batch-size:20}") int batchSize,
            @Value("${parkio.media.erasure-worker.lease-ms:120000}") long leaseMs,
            @Value("${parkio.media.erasure-worker.base-backoff-ms:5000}") long baseBackoffMs,
            @Value("${parkio.media.erasure-worker.max-backoff-ms:900000}") long maxBackoffMs,
            @Value("${parkio.media.erasure-worker.attempt-budget-ms:60000}") long attemptBudgetMs,
            @Value("${parkio.media.storage.call-timeout:15s}") Duration storageCallTimeout) {
        this.jobs = jobs;
        this.storage = storage;
        this.ackOutbox = ackOutbox;
        this.tx = new TransactionTemplate(transactionManager);
        this.clock = clock;
        this.schedulingEnabled = schedulingEnabled;
        this.batchSize = batchSize;
        this.lease = Duration.ofMillis(leaseMs);
        this.baseBackoff = Duration.ofMillis(baseBackoffMs);
        this.maxBackoff = Duration.ofMillis(maxBackoffMs);
        this.attemptBudget = Duration.ofMillis(attemptBudgetMs);
        requirePositive("parkio.media.erasure-worker.attempt-budget-ms", attemptBudget);
        requirePositive("parkio.media.erasure-worker.lease-ms", lease);
        requirePositive("parkio.media.storage.call-timeout", storageCallTimeout);
        Duration needed = attemptBudget.plus(storageCallTimeout.multipliedBy(2)).plus(COMPLETION_MARGIN);
        if (lease.compareTo(needed) < 0) {
            throw new IllegalStateException("parkio.media.erasure-worker.lease-ms (" + lease.toMillis()
                    + ") must be at least attempt-budget-ms + 2 x parkio.media.storage.call-timeout + "
                    + COMPLETION_MARGIN.toSeconds() + "s (" + needed.toMillis() + ")");
        }
        this.objectFailures = Counter.builder("parkio.media.erasure.object.delete.failed")
                .description("Stored objects not confirmed deleted during account erasure (retried)")
                .register(registry);
        this.attemptFailures = Counter.builder("parkio.media.erasure.attempt.failed")
                .description("Media erasure attempts that failed outside object deletion (retried)")
                .register(registry);
        this.budgetStops = Counter.builder("parkio.media.erasure.attempt.budget_exhausted")
                .description("Media erasure attempts that stopped at their time budget with work left (continued)")
                .register(registry);
        Gauge.builder("parkio.media.erasure.jobs.pending", jobs, MediaErasureJobStore::countPendingJobs)
                .description("Media erasure jobs still waiting for confirmed object deletion (no SUCCESS yet)")
                .register(registry);
        Gauge.builder("parkio.media.object_writes.outcome_unknown", jobs, MediaErasureJobStore::countWritesOfUnknownOutcome)
                .description("Recorded object writes whose outcome is unknown; an erasure of their owner waits on them")
                .register(registry);
    }

    /**
     * Lists due jobs (and jobs whose claim expired), then claims each immediately before its
     * attempt so later jobs keep a fresh lease while earlier ones run (crash recovery, outages,
     * backoff).
     */
    @Scheduled(fixedDelayString = "${parkio.media.erasure-worker.poll-interval-ms:30000}")
    public void processDue() {
        if (!schedulingEnabled) {
            return;
        }
        for (UUID jobId : jobs.dueIds(batchSize, clock.instant())) {
            process(jobId);
        }
    }

    /**
     * Claims the job and attempts it once. A failed attempt does not throw: it is recorded on the
     * job, which stays pending with backoff, and no SUCCESS is queued. If another attempt holds an
     * unexpired claim on the job, this call leaves it to that attempt.
     */
    public Outcome process(UUID jobId) {
        Optional<UUID> token;
        try {
            Instant now = clock.instant();
            token = jobs.claim(jobId, now, now.plus(lease));
        } catch (RuntimeException failure) {
            attemptFailures.increment();
            log.warn("media erasure job {} could not be claimed ({}); it stays pending with no SUCCESS",
                    jobId, typesOf(failure));
            log.debug("media erasure job {} claim failure", jobId, failure);
            return Outcome.RETRY_SCHEDULED;
        }
        if (token.isEmpty()) {
            return jobs.find(jobId).isPresent() ? Outcome.RETRY_SCHEDULED : Outcome.NOT_PENDING;
        }
        return process(jobId, token.get());
    }

    private Outcome process(UUID jobId, UUID token) {
        Integer attempts = null;
        try {
            Optional<Job> found = jobs.find(jobId);
            if (found.isEmpty()) {
                return Outcome.NOT_PENDING;
            }
            attempts = found.get().attempts();
            return attempt(found.get(), token);
        } catch (RuntimeException failure) {
            attemptFailures.increment();
            recordAttemptFailure(jobId, token, attempts, failure);
            return Outcome.RETRY_SCHEDULED;
        }
    }

    private Outcome attempt(Job job, UUID token) {
        Instant deadline = clock.instant().plus(attemptBudget);
        int failures = 0;
        boolean budgetSpent = false;
        String firstFailure = null;
        for (StoredMedia media : jobs.remainingMedia(job.authUserId())) {
            if (expired(deadline)) {
                budgetSpent = true;
                break;
            }
            try {
                if (eraseObjects(media, deadline) == Progress.BUDGET_SPENT) {
                    budgetSpent = true;
                    break;
                }
                tx.executeWithoutResult(status -> jobs.deleteMedia(media.mediaId()));
            } catch (RuntimeException e) {
                failures++;
                objectFailures.increment();
                if (firstFailure == null) {
                    firstFailure = "media " + media.mediaId() + ": " + reasonOf(e);
                }
            }
        }
        if (failures == 0 && !budgetSpent) {
            // Earlier versions stored every object of the user here, also those of uploads whose row
            // never committed (a failed upload whose cleanup also failed). An object found here
            // proves that every recorded write of its key was applied; that is committed before the
            // object is removed, whichever of the user's writes it is.
            String prefix = MediaApplicationService.objectKeyPrefix(job.authUserId());
            try {
                budgetSpent = eraseVersions(() -> storage.versionsUnder(prefix), deadline,
                        version -> recordObserved(job.authUserId(), version))
                        == Progress.BUDGET_SPENT;
            } catch (RuntimeException e) {
                failures++;
                objectFailures.increment();
                firstFailure = "key namespace: " + reasonOf(e);
            }
        }
        int outcomeUnknown = 0;
        if (failures == 0 && !budgetSpent) {
            UUID after = null;
            batches:
            while (true) {
                List<ObjectWrite> batch = jobs.unsettledWrites(job.authUserId(), after, WRITE_BATCH);
                for (ObjectWrite write : batch) {
                    after = write.writeId();
                    try {
                        WriteProgress progress = settle(job.authUserId(), write, deadline);
                        if (progress == WriteProgress.BUDGET_SPENT) {
                            budgetSpent = true;
                            break batches;
                        }
                        if (progress == WriteProgress.OUTCOME_UNKNOWN) {
                            outcomeUnknown++;
                        }
                    } catch (RuntimeException e) {
                        failures++;
                        objectFailures.increment();
                        if (firstFailure == null) {
                            firstFailure = "object write " + write.writeId() + ": " + reasonOf(e);
                        }
                    }
                }
                if (batch.size() < WRITE_BATCH) {
                    break;
                }
            }
        }
        Instant now = clock.instant();
        if (failures > 0) {
            jobs.scheduleRetry(job.ackEventId(), token, failures + " object(s) not confirmed deleted; first "
                    + firstFailure, now.plus(backoff(job.attempts() + 1)), now);
            log.warn("media erasure {} objects not confirmed deleted failures={} status=RETRY_SCHEDULED",
                    job.subject(), failures);
            return Outcome.RETRY_SCHEDULED;
        }
        if (budgetSpent) {
            budgetStops.increment();
            jobs.release(job.ackEventId(), token, now, now);
            log.info("media erasure {} attempt budget spent; work continues status=RETRY_SCHEDULED",
                    job.subject());
            return Outcome.RETRY_SCHEDULED;
        }
        if (outcomeUnknown > 0) {
            // No time bound makes such a write harmless: the store may still apply it. The job stays
            // pending and keeps looking until each write's object is observed (and then removed).
            jobs.scheduleRetry(job.ackEventId(), token, outcomeUnknown + " object write(s) of unknown outcome;"
                    + " SUCCESS waits until each is observed", now.plus(backoff(job.attempts() + 1)), now);
            log.warn("media erasure {} waiting for object writes of unknown outcome count={} status=RETRY_SCHEDULED",
                    job.subject(), outcomeUnknown);
            return Outcome.RETRY_SCHEDULED;
        }
        Boolean completed = tx.execute(status -> {
            // Fence first (the same lock order as phase 1): no media write of the owner can be
            // in flight or admitted while this decision is made and committed.
            jobs.holdOwner(job.authUserId());
            if (!jobs.lockClaim(job.ackEventId(), token, clock.instant())) {
                return Boolean.FALSE; // claim expired or taken over: only a live claim finalizes
            }
            if (jobs.countMedia(job.authUserId()) > 0 || jobs.countUnsettledWrites(job.authUserId()) > 0) {
                jobs.release(job.ackEventId(), token, clock.instant(), clock.instant());
                return Boolean.FALSE;
            }
            jobs.deleteIdempotencyRecords(job.authUserId());
            queueSuccess(job);
            jobs.delete(job.ackEventId());
            return Boolean.TRUE;
        });
        if (Boolean.TRUE.equals(completed)) {
            log.info("media erasure {} objects confirmed status=SUCCESS_QUEUED", job.subject());
            return Outcome.ACK_QUEUED;
        }
        return jobs.find(job.ackEventId()).isPresent() ? Outcome.RETRY_SCHEDULED : Outcome.NOT_PENDING;
    }

    /**
     * The live ACK of the erase request, or for a restore-replay job the attempt-bound restore ACK
     * (docs/architecture/erasure-restore-replay-contract.md). The job's id is the ACK's event id.
     */
    private void queueSuccess(Job job) {
        RestoreBinding restore = job.restore();
        if (restore == null) {
            ackOutbox.append(new UserErasureAcknowledgedEvent(
                    job.ackEventId(), job.erasureRequestId(), job.authUserId(), AccountErasureHandler.SERVICE_NAME,
                    "SUCCESS", clock.instant()));
            return;
        }
        ackOutbox.appendRestoreAck(new UserErasureRestoreAcknowledgedEvent(
                job.ackEventId(), restore.recoveryAttemptId(), restore.restoredDatasetId(), restore.erasureSetDigest(),
                job.authUserId(), AccountErasureHandler.SERVICE_NAME, "SUCCESS", clock.instant()));
    }

    /** Erases every object the row names. */
    private Progress eraseObjects(StoredMedia media, Instant deadline) {
        for (String objectKey : media.objectKeys()) {
            if (eraseVersions(() -> storage.versionsOf(media.bucket(), objectKey), deadline)
                    == Progress.BUDGET_SPENT) {
                return Progress.BUDGET_SPENT;
            }
        }
        return Progress.CONFIRMED_ABSENT;
    }

    /**
     * Removes listed versions and delete markers one page at a time until a fresh listing is
     * empty, checking the deadline before every storage call. A version listed again after its
     * delete returned normally means the store kept it: the attempt fails for that key.
     */
    private Progress eraseVersions(Supplier<List<StoredVersion>> listing, Instant deadline) {
        return eraseVersions(listing, deadline, version -> { });
    }

    private Progress eraseVersions(Supplier<List<StoredVersion>> listing, Instant deadline,
                                   Consumer<StoredVersion> beforeRemove) {
        Set<StoredVersion> removed = new HashSet<>();
        while (true) {
            if (expired(deadline)) {
                return Progress.BUDGET_SPENT;
            }
            List<StoredVersion> page = listing.get();
            if (page.isEmpty()) {
                return Progress.CONFIRMED_ABSENT;
            }
            for (StoredVersion version : page) {
                if (removed.contains(version)) {
                    throw new IllegalStateException("stored version still present after delete");
                }
            }
            for (StoredVersion version : page) {
                if (expired(deadline)) {
                    return Progress.BUDGET_SPENT;
                }
                beforeRemove.accept(version);
                storage.removeVersion(version);
                removed.add(version);
            }
        }
    }

    /**
     * Settles one recorded write of the user. A write of unknown outcome is settled only once its
     * object has been observed: that proves its PUT was applied, and that PUT cannot apply again (an
     * upload sends one PUT, transmitted once, under a fresh key). A delete marker is no such object:
     * a delete made it. Until then the write stays.
     */
    private WriteProgress settle(UUID owner, ObjectWrite write, Instant deadline) {
        if (!write.applied()) {
            if (expired(deadline)) {
                return WriteProgress.BUDGET_SPENT;
            }
            if (storage.versionsOf(write.bucket(), write.objectKey()).stream().allMatch(StoredVersion::deleteMarker)) {
                return WriteProgress.OUTCOME_UNKNOWN;
            }
            tx.executeWithoutResult(status ->
                    jobs.markObserved(owner, write.bucket(), write.objectKey(), clock.instant()));
        }
        if (eraseVersions(() -> storage.versionsOf(write.bucket(), write.objectKey()), deadline)
                == Progress.BUDGET_SPENT) {
            return WriteProgress.BUDGET_SPENT;
        }
        tx.executeWithoutResult(status -> jobs.forgetWrite(write.writeId()));
        return WriteProgress.SETTLED;
    }

    /** An object version (not a delete marker) under the user's key: its writes were applied; committed first. */
    private void recordObserved(UUID owner, StoredVersion version) {
        if (!version.deleteMarker()) {
            tx.executeWithoutResult(status ->
                    jobs.markObserved(owner, version.bucket(), version.objectKey(), clock.instant()));
        }
    }

    private static void requirePositive(String name, Duration value) {
        if (value == null || value.isZero() || value.isNegative()) {
            throw new IllegalStateException(name + " must be positive");
        }
    }

    private boolean expired(Instant deadline) {
        return !clock.instant().isBefore(deadline);
    }

    /**
     * Counts the failed attempt on the job and schedules the next one, if this attempt still holds
     * the claim. If even that fails, the claim's lease still expires (so the job is retried) and
     * the recording failure is attached to the original. The keys of older objects embed the user
     * id, so the log line carries ids and exception types only; the detail is on the job row, which
     * is deleted when the erasure completes.
     */
    private void recordAttemptFailure(UUID jobId, UUID token, Integer attempts, RuntimeException failure) {
        try {
            int attempt = (attempts != null ? attempts : jobs.find(jobId).map(Job::attempts).orElse(0)) + 1;
            Instant now = clock.instant();
            jobs.scheduleRetry(jobId, token, "attempt failed: " + reasonOf(failure), now.plus(backoff(attempt)), now);
        } catch (RuntimeException recordFailure) {
            failure.addSuppressed(recordFailure);
        }
        log.warn("media erasure job {} attempt failed ({}); it stays pending with no SUCCESS",
                jobId, typesOf(failure));
        log.debug("media erasure job {} attempt failure", jobId, failure);
    }

    Duration backoff(int attempt) {
        long factor = 1L << Math.min(Math.max(attempt - 1, 0), 20);
        Duration delay = baseBackoff.multipliedBy(factor);
        return delay.compareTo(maxBackoff) > 0 ? maxBackoff : delay;
    }

    private static String reasonOf(RuntimeException e) {
        Throwable cause = e.getCause() != null ? e.getCause() : e;
        return cause.getClass().getSimpleName() + ": " + cause.getMessage();
    }

    private static String typesOf(Throwable failure) {
        StringBuilder types = new StringBuilder(failure.getClass().getSimpleName());
        for (Throwable cause = failure.getCause(); cause != null && cause != cause.getCause(); cause = cause.getCause()) {
            types.append(" <- ").append(cause.getClass().getSimpleName());
        }
        for (Throwable suppressed : failure.getSuppressed()) {
            types.append(" +suppressed ").append(suppressed.getClass().getSimpleName());
        }
        return types.toString();
    }
}
