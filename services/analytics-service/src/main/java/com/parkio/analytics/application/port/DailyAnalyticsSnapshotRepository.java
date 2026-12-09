package com.parkio.analytics.application.port;

import com.parkio.analytics.domain.AnalyticsMetric;
import com.parkio.analytics.domain.AnalyticsMetricType;
import com.parkio.analytics.domain.DailyAnalyticsSnapshot;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;

/** Persistence port for {@link DailyAnalyticsSnapshot}. */
public interface DailyAnalyticsSnapshotRepository {

    DailyAnalyticsSnapshot save(DailyAnalyticsSnapshot snapshot);

    Optional<DailyAnalyticsSnapshot> findByDateAndMetricType(LocalDate snapshotDate, AnalyticsMetricType metricType);

    /** Daily rows from {@code from} to {@code to}, both inclusive, oldest first. */
    List<DailyAnalyticsSnapshot> findBetween(LocalDate from, LocalDate to);

    /** Lifetime totals per metric type that has any row, summed by the database. */
    List<AnalyticsMetric> totalsByMetricType();
}
