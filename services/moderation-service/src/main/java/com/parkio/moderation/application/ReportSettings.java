package com.parkio.moderation.application;

import java.time.Duration;
import java.util.Objects;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The report limits that are configuration (owner decision D-P6): one user files at most
 * {@code parkio.moderation.report-limit.max-reports} reports in {@code parkio.moderation.report-limit.window}
 * (default 30 in 24 hours), and a spot that ended can still be reported for
 * {@code parkio.moderation.ended-spot-report-window} after it ended (default 24 hours; {@code PT0S} refuses
 * every report on an ended spot).
 */
@Component
public class ReportSettings {

    public static final int DEFAULT_MAX_REPORTS = 30;
    public static final Duration DEFAULT_WINDOW = Duration.ofHours(24);
    public static final Duration DEFAULT_ENDED_SPOT_WINDOW = Duration.ofHours(24);

    private final int maxReports;
    private final Duration window;
    private final Duration endedSpotWindow;

    public ReportSettings(@Value("${parkio.moderation.report-limit.max-reports:30}") int maxReports,
                          @Value("${parkio.moderation.report-limit.window:PT24H}") Duration window,
                          @Value("${parkio.moderation.ended-spot-report-window:PT24H}") Duration endedSpotWindow) {
        if (maxReports < 1) {
            throw new IllegalArgumentException("parkio.moderation.report-limit.max-reports must be at least 1");
        }
        if (window.isNegative() || window.isZero()) {
            throw new IllegalArgumentException("parkio.moderation.report-limit.window must be positive");
        }
        if (Objects.requireNonNull(endedSpotWindow, "endedSpotWindow").isNegative()) {
            throw new IllegalArgumentException("parkio.moderation.ended-spot-report-window must not be negative");
        }
        this.maxReports = maxReports;
        this.window = window;
        this.endedSpotWindow = endedSpotWindow;
    }

    public static ReportSettings defaults() {
        return new ReportSettings(DEFAULT_MAX_REPORTS, DEFAULT_WINDOW, DEFAULT_ENDED_SPOT_WINDOW);
    }

    public int maxReports() {
        return maxReports;
    }

    public Duration window() {
        return window;
    }

    public Duration endedSpotWindow() {
        return endedSpotWindow;
    }
}
