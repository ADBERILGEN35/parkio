package com.parkio.moderation.application;

import java.time.Duration;
import java.util.Objects;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The appeal rules that are configuration: how long after a decision it can be appealed
 * ({@code parkio.moderation.appeal.window}, {@code PT0S} closes new appeals), and whether an
 * accepted appeal announces that the decision is reversed
 * ({@code parkio.moderation.appeal.reversal-enabled}), so the services that applied its cost give
 * it back.
 */
@Component
public class AppealSettings {

    public static final Duration DEFAULT_WINDOW = Duration.ofDays(30);

    private final Duration window;
    private final boolean reversalEnabled;

    public AppealSettings(@Value("${parkio.moderation.appeal.window:P30D}") Duration window,
                          @Value("${parkio.moderation.appeal.reversal-enabled:true}") boolean reversalEnabled) {
        this.window = Objects.requireNonNull(window, "window");
        this.reversalEnabled = reversalEnabled;
    }

    public static AppealSettings defaults() {
        return new AppealSettings(DEFAULT_WINDOW, true);
    }

    public Duration window() {
        return window;
    }

    public boolean reversalEnabled() {
        return reversalEnabled;
    }
}
