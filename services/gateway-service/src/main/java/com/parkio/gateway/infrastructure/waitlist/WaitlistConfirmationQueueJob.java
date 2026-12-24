package com.parkio.gateway.infrastructure.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistApplicationService;
import com.parkio.gateway.application.waitlist.WaitlistInterestRepository;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/** Sends the confirmation mails that wait for a new day's number, and shows how many still wait. */
@Component
@EnableScheduling
public class WaitlistConfirmationQueueJob {

    private static final Logger log = LoggerFactory.getLogger(WaitlistConfirmationQueueJob.class);

    private final WaitlistAvailability availability;
    private final WaitlistApplicationService waitlist;
    private final WaitlistInterestRepository interests;
    private final AtomicLong waiting = new AtomicLong();

    public WaitlistConfirmationQueueJob(
            WaitlistAvailability availability,
            WaitlistApplicationService waitlist,
            WaitlistInterestRepository interests,
            MeterRegistry meterRegistry) {
        this.availability = availability;
        this.waitlist = waitlist;
        this.interests = interests;
        Gauge.builder("parkio.waitlist.mail.queued", waiting, AtomicLong::get)
                .description("Waitlist sign-ups that wait for their confirmation mail")
                .register(meterRegistry);
    }

    @Scheduled(fixedDelayString = "PT10M", initialDelayString = "PT10M")
    public void sendQueuedConfirmations() {
        if (!availability.isAvailable()) {
            return;
        }
        try {
            int sent = waitlist.sendQueuedConfirmations();
            waiting.set(interests.countQueuedConfirmations());
            if (sent > 0) {
                log.info("Waitlist confirmations that had waited went out; sent={}, stillWaiting={}", sent, waiting);
            }
        } catch (RuntimeException ex) {
            log.warn("Waitlist confirmations that wait could not be sent; category={}", ex.getClass().getSimpleName());
        }
    }
}
