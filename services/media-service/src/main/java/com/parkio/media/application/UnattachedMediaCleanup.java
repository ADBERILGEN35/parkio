package com.parkio.media.application;

import com.parkio.media.application.port.MediaOwnerFence;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.application.port.SpotMediaUsage;
import com.parkio.media.application.port.UnattachedMediaStore;
import com.parkio.media.application.port.UnattachedMediaStore.Candidate;
import com.parkio.media.application.port.UnattachedMediaStore.OfDeletedSpot;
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
 * each guarded by an answer from parking-service and each restartable:
 * <ol>
 *   <li><b>withdraw:</b> parking-service is asked for the batch; only photos it clearly reports as used
 *       by no spot are soft-deleted (no longer served, and a spot can no longer take them), each in its
 *       own short transaction that takes the owner's erasure fence first and checks the row again;</li>
 *   <li><b>remove</b>, in a later run: only photos withdrawn at least the removal grace ago (default 24
 *       hours) are considered, and parking-service is asked again in that run. A spot creation that saw
 *       the photo ready before the withdrawal has committed long before, so its answer covers it. A
 *       photo now in use is made ready again; for the others the row is first marked as being removed,
 *       then every stored version of the photo and of its small copy is deleted, then the row.</li>
 * </ol>
 * Once a row is marked as being removed it is never restored, only removed (a retry after a crash or a
 * storage failure finishes the removal), so a ready row without its objects cannot arise. No answer, an
 * unclear answer or a refused fence keeps the photo; after the first unanswered question a run only
 * counts the remaining rows as "usage unknown". Photos stored before attachments were recorded carry no
 * mark, and the answer from parking-service is what protects them. Storage and parking-service are never
 * called inside a database transaction. In dry run only the first question is asked and counted:
 * nothing is withdrawn, restored or removed.
 *
 * <p>A photo whose spot parking-service deleted (owner decision D-C4) takes the same two steps with the same
 * questions, at the first run after the event and whatever its age. Dry run does not hold it back: the switch
 * for it is the dry run of parking's ended-spot retention, without which no spot is deleted.
 */
public class UnattachedMediaCleanup {

    private static final Logger log = LoggerFactory.getLogger(UnattachedMediaCleanup.class);

    /** The shortest removal grace accepted; a shorter setting is raised to it. */
    public static final Duration MIN_REMOVAL_GRACE = Duration.ofMinutes(10);

    /**
     * What one run found and did. {@code notInUse}: candidates parking-service confirmed as used by no
     * spot. {@code usageUnknown}: rows skipped because parking-service gave no clear answer.
     * {@code ofDeletedSpots}: photos withdrawn because their spot was deleted, not part of {@code withdrawn}.
     * {@code capped}: the run stopped at its batch limit, so the counts are lower bounds.
     */
    public record Report(boolean dryRun, int candidates, int notInUse, int usageUnknown, int withdrawn,
                         int ofDeletedSpots, int restored, int restoreConflicts, int removed, boolean capped) {

        public boolean parkingUnanswered() {
            return usageUnknown > 0;
        }
    }

    private final UnattachedMediaStore store;
    private final SpotMediaUsage usage;
    private final MediaOwnerFence ownerFence;
    private final MediaStoragePort storage;
    private final TransactionTemplate tx;
    private final Clock clock;
    private final Duration retention;
    private final Duration removalGrace;
    private final int batchSize;
    private final int maxBatchesPerRun;

    public UnattachedMediaCleanup(UnattachedMediaStore store, SpotMediaUsage usage, MediaOwnerFence ownerFence,
                                  MediaStoragePort storage, PlatformTransactionManager transactionManager,
                                  Clock clock, Duration retention, Duration removalGrace, int batchSize,
                                  int maxBatchesPerRun) {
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
        this.removalGrace = effectiveRemovalGrace(removalGrace);
        this.batchSize = batchSize;
        this.maxBatchesPerRun = maxBatchesPerRun;
    }

    /** The grace actually used: at least {@link #MIN_REMOVAL_GRACE}, with a warning when raised. */
    static Duration effectiveRemovalGrace(Duration configured) {
        if (configured == null || configured.compareTo(MIN_REMOVAL_GRACE) < 0) {
            log.warn("Unattached photo clean-up removal grace {} is below {}; using {}", configured,
                    MIN_REMOVAL_GRACE, MIN_REMOVAL_GRACE);
            return MIN_REMOVAL_GRACE;
        }
        return configured;
    }

    public Duration removalGrace() {
        return removalGrace;
    }

    public Report run(boolean dryRun) {
        Instant now = clock.instant();
        Counts counts = new Counts();
        withdrawPhotosOfDeletedSpots(counts);
        withdrawCandidates(now.minus(retention), dryRun, counts);
        if (!Thread.currentThread().isInterrupted()) {
            removeWithdrawn(now.minus(removalGrace), dryRun, counts);
        }
        Report report = new Report(dryRun, counts.candidates, counts.notInUse, counts.usageUnknown, counts.withdrawn,
                counts.ofDeletedSpots, counts.restored, counts.restoreConflicts, counts.removed, counts.capped);
        String capped = report.capped() ? " (capped at " + maxBatchesPerRun * batchSize + " rows per step)" : "";
        if (report.parkingUnanswered()) {
            log.warn("Unattached photo clean-up dryRun={} candidates={}{} notInUse={} unknown: parking-service gave"
                            + " no answer for {} rows; withdrawn={} ofDeletedSpots={} restored={} removed={}"
                            + " retention={}", dryRun,
                    report.candidates(), capped, report.notInUse(), report.usageUnknown(), report.withdrawn(),
                    report.ofDeletedSpots(), report.restored(), report.removed(), retention);
        } else {
            log.info("Unattached photo clean-up dryRun={} candidates={}{} notInUse={} withdrawn={} ofDeletedSpots={}"
                            + " restored={} removed={} retention={}", dryRun, report.candidates(), capped,
                    report.notInUse(), report.withdrawn(), report.ofDeletedSpots(), report.restored(),
                    report.removed(), retention);
        }
        return report;
    }

    private void withdrawPhotosOfDeletedSpots(Counts counts) {
        OfDeletedSpot after = null;
        for (int batch = 0; !Thread.currentThread().isInterrupted(); batch++) {
            if (batch == maxBatchesPerRun) {
                counts.capped = true;
                return;
            }
            List<OfDeletedSpot> photos = store.ofDeletedSpots(after, batchSize);
            if (photos.isEmpty()) {
                return;
            }
            after = photos.get(photos.size() - 1);
            Set<UUID> used = ask(photos.stream().map(OfDeletedSpot::mediaId).toList());
            if (used == null) {
                counts.usageUnknown += photos.size();
                return; // the rows keep their mark for the next run
            }
            for (OfDeletedSpot photo : photos) {
                boolean withdrawn = Boolean.TRUE.equals(tx.execute(status -> {
                    if (!ownerFence.admitWrite(photo.ownerUserId())) {
                        return false;
                    }
                    if (used.contains(photo.mediaId())) {
                        store.keepAfterDeletedSpot(photo.mediaId());
                        return false;
                    }
                    return store.withdrawOfDeletedSpot(photo.mediaId(), clock.instant());
                }));
                if (withdrawn) {
                    counts.ofDeletedSpots++;
                }
            }
            if (photos.size() < batchSize) {
                return;
            }
        }
    }

    private void withdrawCandidates(Instant cutoff, boolean dryRun, Counts counts) {
        Candidate after = null;
        boolean answering = true;
        for (int batch = 0; !Thread.currentThread().isInterrupted(); batch++) {
            if (batch == maxBatchesPerRun) {
                counts.capped = true;
                return;
            }
            List<Candidate> candidates = store.candidates(cutoff, after, batchSize);
            if (candidates.isEmpty()) {
                return;
            }
            after = candidates.get(candidates.size() - 1);
            counts.candidates += candidates.size();
            Set<UUID> used = answering ? ask(candidates.stream().map(Candidate::mediaId).toList()) : null;
            if (used == null) {
                // No clear answer: this and every later row of the run only count as unknown.
                answering = false;
                counts.usageUnknown += candidates.size();
            } else {
                for (Candidate candidate : candidates) {
                    if (used.contains(candidate.mediaId())) {
                        continue;
                    }
                    counts.notInUse++;
                    if (!dryRun && withdraw(candidate, cutoff)) {
                        counts.withdrawn++;
                    }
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

    private void removeWithdrawn(Instant withdrawnBefore, boolean ofDeletedSpotsOnly, Counts counts) {
        Withdrawn after = null;
        boolean answering = true;
        for (int batch = 0; !Thread.currentThread().isInterrupted(); batch++) {
            if (batch == maxBatchesPerRun) {
                counts.capped = true;
                return;
            }
            List<Withdrawn> withdrawn = store.withdrawn(withdrawnBefore, ofDeletedSpotsOnly, after, batchSize);
            if (withdrawn.isEmpty()) {
                return;
            }
            after = withdrawn.get(withdrawn.size() - 1);
            // Rows whose removal already started are finished without a question: their objects may be gone.
            List<UUID> toAsk = withdrawn.stream().filter(w -> !w.removalStarted()).map(Withdrawn::mediaId).toList();
            Set<UUID> used;
            if (toAsk.isEmpty()) {
                used = Set.of();
            } else if (answering) {
                used = ask(toAsk);
            } else {
                used = null;
            }
            if (used == null) {
                answering = false;
                counts.usageUnknown += toAsk.size();
            }
            for (Withdrawn photo : withdrawn) {
                if (photo.removalStarted()) {
                    if (remove(photo)) {
                        counts.removed++;
                    }
                } else if (used == null) {
                    continue; // stays withdrawn, with its objects, until parking-service answers
                } else if (used.contains(photo.mediaId())) {
                    restore(photo, counts);
                } else if (remove(photo)) {
                    counts.removed++;
                }
            }
            if (withdrawn.size() < batchSize) {
                return;
            }
        }
    }

    private Set<UUID> ask(List<UUID> mediaIds) {
        try {
            return usage.inUse(mediaIds);
        } catch (SpotMediaUsage.UsageUnknownException unknown) {
            return null;
        }
    }

    /**
     * A spot took the photo after all. If the owner stored the same photo again meanwhile, the row
     * cannot become ready next to the new one: it stays deleted, with its objects, outside the clean-up,
     * and the case is counted.
     */
    private void restore(Withdrawn photo, Counts counts) {
        try {
            if (Boolean.TRUE.equals(tx.execute(status -> ownerFence.admitWrite(photo.ownerUserId())
                    && store.restore(photo.mediaId(), clock.instant())))) {
                counts.restored++;
            }
        } catch (DataIntegrityViolationException sameFileStoredAgain) {
            tx.executeWithoutResult(status -> store.keepWithdrawn(photo.mediaId()));
            counts.restoreConflicts++;
            log.warn("Withdrawn photo {} is used by a spot but was stored again; kept deleted with its objects",
                    photo.mediaId());
        }
    }

    /**
     * Marks the row as being removed, deletes every version of both objects, then the row. A failure
     * leaves the marked row for the next run, which finishes it.
     */
    private boolean remove(Withdrawn photo) {
        if (!photo.removalStarted()) {
            boolean marked = Boolean.TRUE.equals(tx.execute(status -> ownerFence.admitWrite(photo.ownerUserId())
                    && store.markRemovalStarted(photo.mediaId(), clock.instant())));
            if (!marked) {
                return false;
            }
        }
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
        private int usageUnknown;
        private int withdrawn;
        private int ofDeletedSpots;
        private int restored;
        private int restoreConflicts;
        private int removed;
        private boolean capped;
    }
}
