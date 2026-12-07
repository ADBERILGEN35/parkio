package com.parkio.parking.infrastructure.lifecycle;

import com.parkio.parking.application.ReviewFailureReemissionApplicationService;
import com.parkio.parking.application.ReviewFailureReemissionApplicationService.BatchResult;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/**
 * Opt-in one-shot operator runner that re-emits {@code ParkingSpotReviewFailed} for the spots
 * already in {@code REVIEW_FAILED} (#814), or for the spots of erased owners (#841)
 * (docs/operations/spot-moderation-lifecycle-runbook.md). Disabled by default and a dry run unless
 * told otherwise; never enable on a routine deploy.
 *
 * <p>{@code mode} picks what it re-emits, one mode per run: {@link Mode#REVIEW_FAILED} (the
 * default) or {@link Mode#ERASED_OWNER_SPOTS} (#841), which an operator names explicitly.
 *
 * <p>Walks the spots by id in batches of {@code batch-size}, each batch in its own transaction,
 * and stops after {@code max-batches}. A run that stops there reports {@code complete=false} and
 * the last spot it reached ({@code lastSpotId}); the next run, with {@code start-after} set to that
 * id, goes on from there. Without it a run starts from the first spot again, skips every spot whose
 * event is already in the outbox, and those spots still count towards the cap.
 */
@Component
@ConditionalOnProperty(name = "parkio.parking.review-failure-reemission.enabled", havingValue = "true")
public class ReviewFailureReemissionRunner implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(ReviewFailureReemissionRunner.class);

    /** What one run re-emits. */
    public enum Mode {
        /** Spots in {@code REVIEW_FAILED} whose owner was not erased, with their recorded failure (#814). */
        REVIEW_FAILED,
        /**
         * Every spot the erasure sentinel owns, as {@code OWNER_ERASED}, so moderation-service closes the
         * cases their owners' erasure could not reach (#841).
         */
        ERASED_OWNER_SPOTS
    }

    private final ReviewFailureReemissionApplicationService service;
    private final Mode mode;
    private final boolean dryRun;
    private final int batchSize;
    private final int maxBatches;
    private final UUID startAfter;

    /**
     * @param startAfter the spot id a run starts after: the {@code lastSpotId} an earlier run of the
     *                   same mode reported. Empty or absent starts from the first spot; anything that
     *                   is not a spot id stops the runner before it reads or writes anything.
     */
    public ReviewFailureReemissionRunner(
            ReviewFailureReemissionApplicationService service,
            @Value("${parkio.parking.review-failure-reemission.mode:REVIEW_FAILED}") Mode mode,
            @Value("${parkio.parking.review-failure-reemission.dry-run:true}") boolean dryRun,
            @Value("${parkio.parking.review-failure-reemission.batch-size:200}") int batchSize,
            @Value("${parkio.parking.review-failure-reemission.max-batches:50}") int maxBatches,
            @Value("${parkio.parking.review-failure-reemission.start-after:}") String startAfter) {
        this.service = service;
        this.mode = mode;
        this.dryRun = dryRun;
        this.batchSize = Math.max(1, batchSize);
        this.maxBatches = Math.max(1, maxBatches);
        this.startAfter = startAfter == null || startAfter.isBlank() ? null : UUID.fromString(startAfter.trim());
    }

    @Override
    public void run(ApplicationArguments args) {
        Report report = reemit();
        if (report.mode() == Mode.ERASED_OWNER_SPOTS) {
            log.info("Erased-owner spot re-emission {} batches={} scanned={} emitted={} alreadyInOutbox={} "
                            + "withoutHistory={} noLongerEligible={} complete={} failed={} startAfter={} lastSpotId={}",
                    report.dryRun() ? "DRY_RUN" : "EXECUTE",
                    report.batches(),
                    report.scanned(),
                    report.emitted(),
                    report.alreadyInOutbox(),
                    report.withoutHistory(),
                    report.noLongerEligible(),
                    report.complete(),
                    report.failed(),
                    report.startAfter(),
                    report.lastSpotId());
            return;
        }
        log.info("Review failure re-emission {} batches={} scanned={} emitted={} alreadyInOutbox={} "
                        + "withoutHistory={} noLongerEligible={} erasedOwnerSpots={} complete={} failed={} "
                        + "startAfter={} lastSpotId={}",
                report.dryRun() ? "DRY_RUN" : "EXECUTE",
                report.batches(),
                report.scanned(),
                report.emitted(),
                report.alreadyInOutbox(),
                report.withoutHistory(),
                report.noLongerEligible(),
                report.erasedOwnerSpots(),
                report.complete(),
                report.failed(),
                report.startAfter(),
                report.lastSpotId());
    }

    Report reemit() {
        UUID afterId = startAfter;
        int batches = 0;
        long scanned = 0;
        long emitted = 0;
        long alreadyInOutbox = 0;
        long withoutHistory = 0;
        long noLongerEligible = 0;
        boolean complete = false;
        boolean failed = false;
        while (batches < maxBatches) {
            BatchResult batch;
            try {
                batch = mode == Mode.ERASED_OWNER_SPOTS
                        ? service.reemitErasedOwnerBatch(afterId, batchSize, dryRun)
                        : service.reemitBatch(afterId, batchSize, dryRun);
            } catch (RuntimeException ex) {
                // The batch rolled back; nothing of it was appended. The next run starts after afterId.
                failed = true;
                log.warn("Review failure re-emission ({}) stopped: the batch after spotId={} failed", mode, afterId, ex);
                break;
            }
            batches++;
            scanned += batch.scanned();
            emitted += batch.emitted();
            alreadyInOutbox += batch.alreadyInOutbox();
            withoutHistory += batch.withoutHistory();
            noLongerEligible += batch.noLongerEligible();
            if (batch.lastSpotId() != null) {
                afterId = batch.lastSpotId();
            }
            if (batch.scanned() < batchSize) {
                complete = true;
                break;
            }
        }
        // The #814 mode reports the failed spots it leaves to the erased owners' mode.
        long erasedOwnerSpots = mode == Mode.REVIEW_FAILED ? service.countReviewFailedSpotsOfErasedOwners() : 0;
        return new Report(mode, dryRun, startAfter, batches, scanned, emitted, alreadyInOutbox, withoutHistory,
                noLongerEligible, erasedOwnerSpots, afterId, complete, failed);
    }

    /**
     * One run's totals; {@code complete} is true once a batch came back short of a full page.
     * {@code erasedOwnerSpots} is the #814 mode's count of the failed spots it leaves out (0 in the
     * erased owners' mode, which walks them). {@code lastSpotId} is the last spot of the last batch
     * that committed (or {@code startAfter} when none did): the {@code start-after} of the next run.
     */
    record Report(Mode mode, boolean dryRun, UUID startAfter, int batches, long scanned, long emitted,
                  long alreadyInOutbox, long withoutHistory, long noLongerEligible, long erasedOwnerSpots,
                  UUID lastSpotId, boolean complete, boolean failed) {
    }
}
