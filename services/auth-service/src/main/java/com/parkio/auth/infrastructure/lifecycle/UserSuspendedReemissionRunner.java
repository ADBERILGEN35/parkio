package com.parkio.auth.infrastructure.lifecycle;

import com.parkio.auth.application.UserSuspendedReemissionService;
import com.parkio.auth.application.UserSuspendedReemissionService.BatchResult;
import com.parkio.auth.infrastructure.recovery.RecoveryReplayLaunch;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/**
 * Opt-in, operator-run, one-off: sends {@code UserSuspended} again for every account suspended now
 * (docs/operations/ADMIN-PANEL.md, "Re-sending suspensions"). Off by default and a dry run unless told
 * otherwise; never enable it on a routine deploy. Walks the accounts by id in batches, each in its own
 * transaction, and stops after {@code max-batches}; a second run skips what the first one sent. Its log line
 * holds counts only, no account ids.
 */
@Component
@ConditionalOnProperty(name = "parkio.auth.suspension-reemission.enabled", havingValue = "true")
@Profile("!" + RecoveryReplayLaunch.PROFILE)
public class UserSuspendedReemissionRunner implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(UserSuspendedReemissionRunner.class);

    private final UserSuspendedReemissionService service;
    private final boolean dryRun;
    private final int batchSize;
    private final int maxBatches;

    public UserSuspendedReemissionRunner(
            UserSuspendedReemissionService service,
            @Value("${parkio.auth.suspension-reemission.dry-run:true}") boolean dryRun,
            @Value("${parkio.auth.suspension-reemission.batch-size:200}") int batchSize,
            @Value("${parkio.auth.suspension-reemission.max-batches:50}") int maxBatches) {
        this.service = service;
        this.dryRun = dryRun;
        this.batchSize = Math.max(1, batchSize);
        this.maxBatches = Math.max(1, maxBatches);
    }

    @Override
    public void run(ApplicationArguments args) {
        Report report = reemit();
        log.info("UserSuspended re-emission {} batches={} scanned={} emitted={} alreadyEmitted={} complete={} "
                        + "failed={}",
                dryRun ? "DRY_RUN" : "EXECUTE", report.batches(), report.scanned(), report.emitted(),
                report.alreadyEmitted(), report.complete(), report.failed());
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
    record Report(int batches, long scanned, long emitted, long alreadyEmitted, boolean complete, boolean failed) {
    }
}
