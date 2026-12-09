package com.parkio.parking.infrastructure.metrics;

import com.parkio.parking.externalsource.MunicipalLogText;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Tells operators which records of one municipal feed a sync run rejected, and why. A record that is
 * rejected on every run keeps the runs at PARTIAL_SUCCESS, so facilities that left the feed are no
 * longer removed, and the rejected count alone does not say which record to fix. This class observes
 * and never changes what is published:
 * <ul>
 *   <li>The source's counter counts each run's rejected records by reason: a validator code, or a
 *       {@code *_repeated} code for a record whose id the run had already taken. A record with several
 *       reasons counts once for each. Its labels are {@code source_key} and {@code reason} only, never
 *       the record id.</li>
 *   <li>Each run logs one WARN line per rejected record, for at most {@value #MAX_LOGGED_RECORDS}
 *       records: the provider's id under the provider's own field name, made printable
 *       ({@link MunicipalLogText}) and capped at {@value #MAX_LOGGED_ID_LENGTH} code points, and the
 *       reason codes. One more line counts the records left out. Nothing else of a record is logged.</li>
 * </ul>
 * Call it once per run.
 */
public class MunicipalRejectedRecordObserver {
    public static final int MAX_LOGGED_RECORDS = 10;
    public static final int MAX_LOGGED_ID_LENGTH = 40;
    private static final Logger log = LoggerFactory.getLogger(MunicipalRejectedRecordObserver.class);

    /** A rejected record: its id in the feed, which may be missing, and the reason codes. */
    public record Rejection(String id, List<String> reasons) {}

    private final MeterRegistry registry;
    private final String sourceKey;
    private final String metric;
    private final String idField;

    /**
     * @param metric  the counter's name, one per provider ({@code parkio.municipal.<provider>.rejected_records})
     * @param idField the name of the record id in the provider's feed, used as the log key
     */
    public MunicipalRejectedRecordObserver(MeterRegistry registry, String sourceKey, String metric, String idField) {
        this.registry = registry;
        this.sourceKey = sourceKey;
        this.metric = metric;
        this.idField = idField;
    }

    /** Counts and names the records that one sync run rejected. */
    public void observe(List<Rejection> rejections) {
        int logged = 0;
        for (Rejection rejection : rejections) {
            rejection.reasons().forEach(reason -> counter(reason).increment());
            if (logged < MAX_LOGGED_RECORDS) {
                logged++;
                log.warn("municipal_sync_record_rejected sourceKey={} {}=\"{}\" reasons={}",
                        sourceKey, idField, printable(rejection.id()), String.join(",", rejection.reasons()));
            }
        }
        if (rejections.size() > logged) {
            log.warn("municipal_sync_records_rejected_not_logged sourceKey={} rejected={} logged={}",
                    sourceKey, rejections.size(), logged);
        }
    }

    private Counter counter(String reason) {
        return Counter.builder(metric)
                .description("Records of a municipal feed that a sync run rejected, by reason; a record with"
                        + " several reasons counts once for each")
                .tag("source_key", sourceKey)
                .tag("reason", reason)
                .register(registry);
    }

    private static String printable(String id) {
        return id == null ? "" : MunicipalLogText.quotable(id.trim(), MAX_LOGGED_ID_LENGTH);
    }
}
