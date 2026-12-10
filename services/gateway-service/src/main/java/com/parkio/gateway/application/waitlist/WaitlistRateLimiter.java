package com.parkio.gateway.application.waitlist;

import reactor.core.publisher.Mono;

public interface WaitlistRateLimiter {

    Mono<Void> check(String ipHash, String emailHash);

    /** Confirm and unsubscribe attempts of one client, counted apart from submissions. */
    Mono<Void> checkTokenAttempt(String ipHash);
}
