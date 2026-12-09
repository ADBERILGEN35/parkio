package com.parkio.gamification.infrastructure.config;

import com.parkio.gamification.application.LeaderboardPseudonyms;
import com.parkio.gamification.application.LeaderboardSettings;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/**
 * Infrastructure wiring: a system-UTC {@link Clock}, the application's
 * {@link LeaderboardSettings} derived from properties (so the application layer
 * stays free of Spring config types), and scheduling for the outbox relay poller.
 */
@Configuration
@EnableConfigurationProperties(GamificationProperties.class)
@EnableScheduling
public class GamificationInfrastructureConfig {

    private static final Logger log = LoggerFactory.getLogger(GamificationInfrastructureConfig.class);

    @Bean
    public Clock clock() {
        return Clock.systemUTC();
    }

    @Bean
    public LeaderboardSettings leaderboardSettings(GamificationProperties properties) {
        return new LeaderboardSettings(
                properties.getLeaderboard().getDefaultLimit(),
                properties.getLeaderboard().getMaxLimit());
    }

    /**
     * Leaderboard pseudonyms keyed from the gateway secret the service already requires (the key
     * is derived for this purpose only). Rotating that secret changes every pseudonym once.
     */
    @Bean
    public LeaderboardPseudonyms leaderboardPseudonyms(
            @Value("${parkio.gateway.internal-secret:}") String gatewaySecret) {
        if (gatewaySecret == null || gatewaySecret.isBlank()) {
            log.warn("No gateway secret configured: leaderboard pseudonyms use a per-start random key");
            return LeaderboardPseudonyms.withRandomKey();
        }
        return new LeaderboardPseudonyms(gatewaySecret.getBytes(StandardCharsets.UTF_8));
    }
}
