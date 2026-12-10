package com.parkio.user.infrastructure.lifecycle;

import com.parkio.user.application.SavedPlaceApplicationService;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

/**
 * Idempotent Smart Return HOME → SavedPlace(HOME) backfill (WP-SPA-03).
 * Controlled by {@code parkio.spa.saved-places.migration-enabled}. A failed batch stops the run without failing
 * the start; it is logged with its exception and counted in {@code parkio.user.saved_places_home_migration.failed_batches}.
 */
@Component
public class SavedPlacesHomeMigrationRunner implements ApplicationRunner {

    static final String FAILED_BATCHES = "parkio.user.saved_places_home_migration.failed_batches";

    private static final Logger log = LoggerFactory.getLogger(SavedPlacesHomeMigrationRunner.class);

    private final SavedPlaceApplicationService savedPlaces;
    private final boolean migrationEnabled;
    private final int batchSize;
    private final Counter failedBatches;

    public SavedPlacesHomeMigrationRunner(
            SavedPlaceApplicationService savedPlaces,
            MeterRegistry registry,
            @Value("${parkio.spa.saved-places.migration-enabled:false}") boolean migrationEnabled,
            @Value("${parkio.spa.saved-places.migration-batch-size:200}") int batchSize) {
        this.savedPlaces = savedPlaces;
        this.migrationEnabled = migrationEnabled;
        this.batchSize = batchSize;
        this.failedBatches = Counter.builder(FAILED_BATCHES)
                .description("Saved-places HOME backfill batches that failed (each stops that start's run)")
                .register(registry);
    }

    @Override
    public void run(ApplicationArguments args) {
        if (!migrationEnabled) {
            return;
        }
        int total = 0;
        int loops = 0;
        while (loops < 10_000) {
            int migrated;
            try {
                migrated = savedPlaces.backfillLegacyHomes(batchSize);
            } catch (RuntimeException ex) {
                // For example a profile erased while its batch ran. The backfill is idempotent: the next start
                // continues it, and the service starts now instead of failing on a one-off task.
                failedBatches.increment();
                log.warn("saved-places home migration stopped after {} rows; the next start continues", total, ex);
                return;
            }
            total += migrated;
            loops++;
            if (migrated == 0) {
                break;
            }
        }
        log.info("saved-places home migration finished totalMigrated={}", total);
    }
}
