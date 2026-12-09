package com.parkio.auth.infrastructure.lifecycle;

import com.parkio.auth.application.UserSuspendedReemissionService;
import com.parkio.auth.application.UserSuspendedReemissionService.BatchResult;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;

/**
 * The work of the one-shot re-emission (docs/operations/ADMIN-PANEL.md, "Re-sending suspensions"): walks the
 * suspended accounts by id in batches, each in its own transaction, and stops after {@code max-batches}; a
 * second run skips what the first one sent. Not a component: it exists only in the command context that
 * {@link UserSuspendedReemissionLaunch} starts, never in a running service. Its log line holds counts only.
 */
public class UserSuspendedReemissionCommand {

    private static final Logger log = LoggerFactory.getLogger(UserSuspendedReemissionCommand.class);

    private final UserSuspendedReemissionService service;
    private final boolean dryRun;
    private final int batchSize;
    private final int maxBatches;

    public UserSuspendedReemissionCommand(
            UserSuspendedReemissionService service,
            @Value("${parkio.auth.suspension-reemission.dry-run:true}") boolean dryRun,
            @Value("${parkio.auth.suspension-reemission.batch-size:200}") int batchSize,
            @Value("${parkio.auth.suspension-reemission.max-batches:50}") int maxBatches) {
        this.service = service;
        this.dryRun = dryRun;
        this.batchSize = Math.max(1, batchSize);
        this.maxBatches = Math.max(1, maxBatches);
    }

    /** Runs once and logs the totals. */
    public Report run() {
        Report report = reemit();
        log.info("UserSuspended re-emission {} batches={} scanned={} emitted={} alreadyEmitted={} complete={} "
                        + "failed={}",
                dryRun ? "DRY_RUN" : "EXECUTE", report.batches(), report.scanned(), report.emitted(),
                report.alreadyEmitted(), report.complete(), report.failed());
        return report;
    }

    Report reemit() {
        UUID afterId = null;
        int batches = 0;
        long scanned = 0;
        long emitted = 0;
        long alreadyEmitted = 0;
        boolean complete = false;
        boolean failed = false;
        while (batches < maxBatches) {
            BatchResult batch;
            try {
                batch = service.reemitBatch(afterId, batchSize, dryRun);
            } catch (RuntimeException ex) {
                // The batch rolled back; a second run skips what earlier batches sent.
                failed = true;
                log.warn("UserSuspended re-emission stopped after {} batches: a batch failed ({})",
                        batches, ex.getClass().getSimpleName());
                break;
            }
            batches++;
            scanned += batch.scanned();
            emitted += batch.emitted();
            alreadyEmitted += batch.alreadyEmitted();
            afterId = batch.lastUserId();
            if (batch.scanned() < batchSize) {
                complete = true;
                break;
            }
        }
        return new Report(batches, scanned, emitted, alreadyEmitted, complete, failed);
    }

    /** One run's totals; {@code complete} is true once a batch came back short of a full page. */
    public record Report(int batches, long scanned, long emitted, long alreadyEmitted, boolean complete,
                         boolean failed) {

        /** 0 done, 1 a batch failed, 3 stopped at the batch cap: run it again. */
        public int exitCode() {
            if (failed) {
                return UserSuspendedReemissionLaunch.EXIT_FAILED;
            }
            return complete ? UserSuspendedReemissionLaunch.EXIT_DONE : UserSuspendedReemissionLaunch.EXIT_INCOMPLETE;
        }
    }
}
