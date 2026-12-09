package com.parkio.parking.infrastructure.izum;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Tells operators which IZUM records a sync run rejected, and why. A record that is rejected on every
 * run keeps the runs at PARTIAL_SUCCESS, so facilities that left the feed are no longer removed, and
 * the rejected count alone does not say which record to fix. This class observes and never changes
 * what is published:
 * <ul>
 *   <li>{@value #METRIC} counts each run's rejected records by reason: a code of
 *       {@link IzumRecordValidator}, or {@value #REPEATED_UFID} for a record whose ufid the run had
 *       already accepted. A record with several reasons counts once for each. Its labels are
 *       {@code source_key} and {@code reason} only, never the ufid.</li>
 *   <li>Each run logs one WARN line per rejected record, for at most {@value #MAX_LOGGED_RECORDS}
 *       records: the ufid, sanitised and capped like an unknown status, and the reason codes. One
 *       more line counts the records left out. Nothing else of a record is logged.</li>
 * </ul>
 */
@Component
public class IzumRejectedRecordObserver {
    static final String METRIC = "parkio.municipal.izum.rejected_records";
    static final String REPEATED_UFID = "ufid_repeated";
    static final int MAX_LOGGED_RECORDS = 10;
    private static final Logger log = LoggerFactory.getLogger(IzumRejectedRecordObserver.class);

    /** A rejected record: its ufid, which may be missing, and the reason codes. */
    record Rejection(String ufid, List<String> reasons) {}

    private final MeterRegistry registry;

    public IzumRejectedRecordObserver(MeterRegistry registry) {
        this.registry = registry;
    }

    /** Counts and names the records that one sync run rejected. */
    public void observe(List<Rejection> rejections) {
        int logged = 0;
        for (Rejection rejection : rejections) {
            rejection.reasons().forEach(reason -> counter(reason).increment());
            if (logged < MAX_LOGGED_RECORDS) {
                logged++;
                log.warn("municipal_sync_record_rejected sourceKey={} ufid=\"{}\" reasons={}",
                        IzumMunicipalParkingAdapter.SOURCE_KEY, printable(rejection.ufid()),
                        String.join(",", rejection.reasons()));
            }
        }
        if (rejections.size() > logged) {
            log.warn("municipal_sync_records_rejected_not_logged sourceKey={} rejected={} logged={}",
                    IzumMunicipalParkingAdapter.SOURCE_KEY, rejections.size(), logged);
        }
    }

    private Counter counter(String reason) {
        return Counter.builder(METRIC)
                .description("IZUM records a sync run rejected, by reason; a record with several reasons counts"
                        + " once for each")
                .tag("source_key", IzumMunicipalParkingAdapter.SOURCE_KEY)
                .tag("reason", reason)
                .register(registry);
    }

    private static String printable(String ufid) {
        return ufid == null ? "" : IzumStatusObserver.sanitise(ufid);
    }
}
