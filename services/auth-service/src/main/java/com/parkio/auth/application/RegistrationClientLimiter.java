package com.parkio.auth.application;

import java.time.Duration;
import java.util.Optional;

/**
 * How many registrations one client sends in an hour, whatever became of them. The refusal depends on the client
 * alone, so it says nothing about the address it asked for.
 */
public interface RegistrationClientLimiter {

    /**
     * Counts one registration of the client.
     *
     * @param clientKey the gateway-resolved client, or {@code null} for the shared unknown client
     * @return empty when it may go on, otherwise how long the client has to wait
     */
    Optional<Duration> take(String clientKey);
}
