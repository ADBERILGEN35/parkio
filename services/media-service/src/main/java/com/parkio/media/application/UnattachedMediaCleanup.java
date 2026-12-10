package com.parkio.media.application;

import com.parkio.media.application.port.MediaOwnerFence;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.application.port.SpotMediaUsage;
import com.parkio.media.application.port.UnattachedMediaStore;
import com.parkio.media.application.port.UnattachedMediaStore.Candidate;
import com.parkio.media.application.port.UnattachedMediaStore.Withdrawn;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Removes photos that never became a spot (owner decision D-E1). A ready photo no spot is known to use
 * and older than the retention is a candidate; deleting it cannot be undone, so it goes in two steps,
 * each guarded by parking-service's answer and each restartable:
 * <ol>
 *   <li><b>withdraw:</b> parking-service is asked for the batch; only photos it clearly reports as used
 *       by no spot are soft-deleted (no longer served, and a spot can no longer take them), each in its
 *       own short transaction that takes the owner's erasure fence first and checks the row again;</li>
 *   <li><b>remove:</b> parking-service is asked again for the withdrawn photos, which closes the moment
 *       between the first answer and the withdrawal. A photo now in use is made ready again; the others
 *       lose every stored version of the photo and of its small copy, and then their row.</li>
 * </ol>
 * No answer, an unclear answer or a refused fence keeps the photo. Photos stored before attachments
 * were recorded carry no mark, and parking-service's answer is what protects them. Storage and
 * parking-service are never called inside a database transaction. In dry-run only the first question
 * is asked and counted: nothing is withdrawn, restored or removed.
 */
public class UnattachedMediaCleanup {

    private static final Logger log = LoggerFactory.getLogger(UnattachedMediaCleanup.class);

    /** What one run found and did. */
    public record Report(boolean dryRun, int candidates, int notInUse, int withdrawn, int restored, int removed,
                         boolean parkingUnanswered) {
    }

    private final UnattachedMediaStore store;
    private final SpotMediaUsage usage;
    private final MediaOwnerFence ownerFence;
    private final MediaStoragePort storage;
    private final TransactionTemplate tx;
    private final Clock clock;
    private final Duration retention;
    private final int batchSize;
    private final int maxBatchesPerRun;

    public UnattachedMediaCleanup(UnattachedMediaStore store, SpotMediaUsage usage, MediaOwnerFence ownerFence,
                                  MediaStoragePort storage, PlatformTransactionManager transactionManager,
                                  Clock clock, Duration retention, int batchSize, int maxBatchesPerRun) {
        if (batchSize < 1 || batchSize > SpotMediaUsage.MAX_IDS_PER_QUESTION) {
            throw new IllegalArgumentException("batch size must be between 1 and "
                    + SpotMediaUsage.MAX_IDS_PER_QUESTION + ", was " + batchSize);
        }
        if (retention == null || retention.isNegative() || retention.isZero()) {
            throw new IllegalArgumentException("retention must be positive, was " + retention);
        }
        if (maxBatchesPerRun < 1) {
            throw new IllegalArgumentException("max batches per run must be positive, was " + maxBatchesPerRun);
        }
        this.store = store;
        this.usage = usage;
        this.ownerFence = ownerFence;
        this.storage = storage;
        this.tx = new TransactionTemplate(transactionManager);
        this.clock = clock;
        this.retention = retention;
        this.batchSize = batchSize;
        this.maxBatchesPerRun = maxBatchesPerRun;
    }

    public Report run(boolean dryRun) {
        Instant cutoff = clock.instant().minus(retention);
        Counts counts = new Counts();
        withdrawCandidates(cutoff, dryRun, counts);
        if (!dryRun && !Thread.currentThread().isInterrupted()) {
            removeWithdrawn(counts);
        }
        Report report = new Report(dryRun, counts.candidates, counts.notInUse, counts.withdrawn, counts.restored,
                counts.removed, counts.parkingUnanswered);
        log.info("Unattached photo clean-up dryRun={} candidates={} notInUse={} withdrawn={} restored={} removed={}"
                        + " parkingUnanswered={} retention={}", dryRun, report.candidates(), report.notInUse(),
                report.withdrawn(), report.restored(), report.removed(), report.parkingUnanswered(), retention);
        return report;
    }

    private void withdrawCandidates(Instant cutoff, boolean dryRun, Counts counts) {
        Candidate after = null;
        for (int batch = 0; batch < maxBatchesPerRun && !Thread.currentThread().isInterrupted(); batch++) {
            List<Candidate> candidates = store.candidates(cutoff, after, batchSize);
            if (candidates.isEmpty()) {
                return;
            }
            after = candidates.get(candidates.size() - 1);
            counts.candidates += candidates.size();
            Set<UUID> used = ask(candidates.stream().map(Candidate::mediaId).toList(), counts);
            if (used == null) {
                return;
            }
            for (Candidate candidate : candidates) {
                if (used.contains(candidate.mediaId())) {
                    continue;
                }
                counts.notInUse++;
                if (!dryRun && withdraw(candidate, cutoff)) {
                    counts.withdrawn++;
                }
            }
            if (candidates.size() < batchSize) {
                return;
            }
        }
    }

    /** Fence first: an owner whose erasure started is left to the erasure, which removes everything. */
    private boolean withdraw(Candidate candidate, Instant cutoff) {
        return Boolean.TRUE.equals(tx.execute(status -> ownerFence.admitWrite(candidate.ownerUserId())
                && store.withdraw(candidate.mediaId(), cutoff, clock.instant())));
    }

    private void removeWithdrawn(Counts counts) {
        Withdrawn after = null;
        for (int batch = 0; batch < maxBatchesPerRun && !Thread.currentThread().isInterrupted(); batch++) {
            List<Withdrawn> withdrawn = store.withdrawn(after, batchSize);
            if (withdrawn.isEmpty()) {
                return;
            }
            after = withdrawn.get(withdrawn.size() - 1);
            Set<UUID> used = ask(withdrawn.stream().map(Withdrawn::mediaId).toList(), counts);
            if (used == null) {
                // Withdrawn photos stay withdrawn, with their objects, until parking-service answers.
                return;
            }
            for (Withdrawn photo : withdrawn) {
                if (used.contains(photo.mediaId())) {
                    if (restore(photo)) {
                        counts.restored++;
                    }
                } else if (remove(photo)) {
                    counts.removed++;
                }
            }
            if (withdrawn.size() < batchSize) {
                return;
            }
        }
    }

    private Set<UUID> ask(List<UUID> mediaIds, Counts counts) {
        try {
            return usage.inUse(mediaIds);
        } catch (SpotMediaUsage.UsageUnknownException unknown) {
            counts.parkingUnanswered = true;
            return null;
        }
    }

    /**
     * A spot took the photo after all. If the owner stored the same photo again meanwhile, the row
     * cannot become ready next to the new one: it stays deleted, with its objects, outside the clean-up.
     */
    private boolean restore(Withdrawn photo) {
        try {
            return Boolean.TRUE.equals(tx.execute(status -> ownerFence.admitWrite(photo.ownerUserId())
                    && store.restore(photo.mediaId(), clock.instant())));
        } catch (DataIntegrityViolationException sameFileStoredAgain) {
            tx.executeWithoutResult(status -> store.keepWithdrawn(photo.mediaId()));
            log.warn("Withdrawn photo {} is used by a spot but was stored again; kept deleted with its objects",
                    photo.mediaId());
            return false;
        }
    }

    /** Every version of both objects first, then the row; a failure leaves the row for the next run. */
    private boolean remove(Withdrawn photo) {
        try {
            storage.delete(photo.objectKey());
            if (photo.smallObjectKey() != null) {
                storage.delete(photo.smallObjectKey());
            }
        } catch (RuntimeException storageFailure) {
            log.warn("Could not remove the objects of withdrawn photo {} ({}); retried on the next run",
                    photo.mediaId(), storageFailure.getClass().getSimpleName());
            return false;
        }
        return Boolean.TRUE.equals(tx.execute(status -> ownerFence.admitWrite(photo.ownerUserId())
                && store.removeRow(photo.mediaId())));
    }

    private static final class Counts {
        private int candidates;
        private int notInUse;
        private int withdrawn;
        private int restored;
        private int removed;
        private boolean parkingUnanswered;
    }
}
