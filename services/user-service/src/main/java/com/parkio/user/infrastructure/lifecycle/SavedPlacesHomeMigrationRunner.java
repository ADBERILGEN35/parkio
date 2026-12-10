package com.parkio.user.infrastructure.lifecycle;

import com.parkio.user.application.SavedPlaceApplicationService;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.lang.reflect.Method;
import java.sql.SQLException;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

/**
 * Idempotent Smart Return HOME → SavedPlace(HOME) backfill (WP-SPA-03).
 * Controlled by {@code parkio.spa.saved-places.migration-enabled}. A failed batch stops the run without failing
 * the start; it is counted in {@code parkio.user.saved_places_home_migration.failed_batches} and logged without the
 * driver's message or detail (see {@link #safeFailure}).
 */
@Component
public class SavedPlacesHomeMigrationRunner implements ApplicationRunner {

    private static final int MAX_CAUSE_DEPTH = 20;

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
                log.warn("saved-places home migration stopped at batch {} (batch size {}) after {} rows; the next"
                        + " start continues", loops + 1, batchSize, total, safeFailure(ex));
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

    /**
     * What an operator needs from a failed batch, and nothing from the row: PostgreSQL's message and detail can
     * hold the failing row ("Failing row contains (...)"), a home location among it, so neither the original
     * exception nor its causes are logged. The result carries the exception class, the SQL state and the
     * constraint name, with the original stack trace.
     */
    static RuntimeException safeFailure(RuntimeException ex) {
        String sqlState = null;
        String constraint = null;
        // At most MAX_CAUSE_DEPTH causes, and never one already seen, so a cause cycle cannot loop.
        Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        int depth = 0;
        for (Throwable t = ex; t != null && depth < MAX_CAUSE_DEPTH && seen.add(t); t = t.getCause(), depth++) {
            if (t instanceof SQLException sql && sqlState == null) {
                sqlState = sql.getSQLState();
            }
            if (constraint == null) {
                constraint = constraintName(t);
            }
        }
        RuntimeException safe = new IllegalStateException("batch failed: " + ex.getClass().getName()
                + " sqlState=" + sqlState + " constraint=" + constraint);
        safe.setStackTrace(ex.getStackTrace());
        return safe;
    }

    /** The constraint name PostgreSQL reports (driver type not on the compile path), or null. */
    private static String constraintName(Throwable t) {
        try {
            Method serverMessage = t.getClass().getMethod("getServerErrorMessage");
            serverMessage.setAccessible(true);
            Object message = serverMessage.invoke(t);
            if (message == null) {
                return null;
            }
            Method getConstraint = message.getClass().getMethod("getConstraint");
            getConstraint.setAccessible(true);
            Object name = getConstraint.invoke(message);
            return name == null ? null : name.toString();
        } catch (ReflectiveOperationException | RuntimeException e) {
            return null;
        }
    }
}
