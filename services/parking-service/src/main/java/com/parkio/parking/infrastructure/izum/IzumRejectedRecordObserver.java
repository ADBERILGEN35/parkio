package com.parkio.parking.infrastructure.izum;

import com.parkio.parking.infrastructure.metrics.MunicipalRejectedRecordObserver;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.stereotype.Component;

/**
 * Names and counts the IZUM records a sync run rejected ({@link MunicipalRejectedRecordObserver}): the
 * counter is {@value #METRIC}, the log key is {@code ufid}, and a reason is a code of
 * {@link IzumRecordValidator} or {@value #REPEATED_UFID} for a record whose ufid the run had already
 * accepted.
 */
@Component
public class IzumRejectedRecordObserver extends MunicipalRejectedRecordObserver {
    static final String METRIC = "parkio.municipal.izum.rejected_records";
    static final String REPEATED_UFID = "ufid_repeated";

    public IzumRejectedRecordObserver(MeterRegistry registry) {
        super(registry, IzumMunicipalParkingAdapter.SOURCE_KEY, METRIC, "ufid");
    }
}
