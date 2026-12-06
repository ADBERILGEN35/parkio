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
 * already in {@code REVIEW_FAILED} (#814, docs/operations/spot-moderation-lifecycle-runbook.md).
 * Disabled by default and a dry run unless told otherwise; never enable on a routine deploy.
 *
 * <p>Walks the spots by id in batches of {@code batch-size}, each batch in its own transaction,
 * and stops after {@code max-batches}. A run that stops there reports {@code complete=false};
 * running it again skips every spot whose event is already in the outbox.
 */
@Component
@ConditionalOnProperty(name = "parkio.parking.review-failure-reemission.enabled", havingValue = "true")
public class ReviewFailureReemissionRunner implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(ReviewFailureReemissionRunner.class);

    /** RED skeleton (#841). */
    public enum Mode { REVIEW_FAILED, ERASED_OWNER_SPOTS }

    private final ReviewFailureReemissionApplicationService service;
    private final Mode mode;
    private final boolean dryRun;
    private final int batchSize;
    private final int maxBatches;

    public ReviewFailureReemissionRunner(
            ReviewFailureReemissionApplicationService service,
            @Value("${parkio.parking.review-failure-reemission.mode:REVIEW_FAILED}") Mode mode,
            @Value("${parkio.parking.review-failure-reemission.dry-run:true}") boolean dryRun,
            @Value("${parkio.parking.review-failure-reemission.batch-size:200}") int batchSize,
            @Value("${parkio.parking.review-failure-reemission.max-batches:50}") int maxBatches) {
        this.service = service;
        this.mode = mode;
        this.dryRun = dryRun;
        this.batchSize = Math.max(1, batchSize);
        this.maxBatches = Math.max(1, maxBatches);
    }

    @Override
    public void run(ApplicationArguments args) {
        Report report = reemit();
        log.info("Review failure re-emission {} batches={} scanned={} emitted={} alreadyInOutbox={} "
                        + "withoutHistory={} noLongerEligible={} erasedOwnerSpots={} complete={} failed={}",
                report.dryRun() ? "DRY_RUN" : "EXECUTE",
                report.batches(),
                report.scanned(),
                report.emitted(),
                report.alreadyInOutbox(),
                report.withoutHistory(),
                report.noLongerEligible(),
                report.erasedOwnerSpots(),
                report.complete(),
                report.failed());
    }

    Report reemit() {
        UUID afterId = null;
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
                batch = service.reemitBatch(afterId, batchSize, dryRun);
            } catch (RuntimeException ex) {
                // The batch rolled back; nothing of it was appended. A later run picks it up again.
                failed = true;
                log.warn("Review failure re-emission stopped: the batch after spotId={} failed", afterId, ex);
                break;
            }
            batches++;
            scanned += batch.scanned();
            emitted += batch.emitted();
            alreadyInOutbox += batch.alreadyInOutbox();
            withoutHistory += batch.withoutHistory();
            noLongerEligible += batch.noLongerEligible();
            if (batch.scanned() < batchSize) {
                complete = true;
                break;
            }
            afterId = batch.lastSpotId();
        }
        return new Report(mode, dryRun, batches, scanned, emitted, alreadyInOutbox, withoutHistory, noLongerEligible,
                service.countReviewFailedSpotsOfErasedOwners(), complete, failed);
    }

    /** One run's totals; {@code complete} is true once a batch came back short of a full page. */
    record Report(Mode mode, boolean dryRun, int batches, long scanned, long emitted, long alreadyInOutbox,
                  long withoutHistory, long noLongerEligible, long erasedOwnerSpots, boolean complete,
                  boolean failed) {
    }
}
