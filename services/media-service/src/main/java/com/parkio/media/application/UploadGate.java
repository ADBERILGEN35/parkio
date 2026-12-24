package com.parkio.media.application;

import com.parkio.media.domain.exception.MediaErrorCode;
import com.parkio.media.domain.exception.MediaException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Lets an upload into a {@link UploadSlots slot}. The slots serve every account from one queue, so an
 * account has at most one upload in them and in the queue, and a limited number of attempts an hour:
 * otherwise one that keeps sending photos, refused ones or one it already has, leaves no slot to anybody.
 *
 * <p>An attempt counts once it got its slot, whatever becomes of it. One that got none cost nobody
 * anything and does not count.
 *
 * <p>Both are kept in the memory of this instance: a restart starts the hour anew, and a second instance
 * would count on its own.
 */
public final class UploadGate {

    private static final Duration WINDOW = Duration.ofHours(1);

    private final UploadSlots slots;
    private final int hourlyAttempts;
    private final Clock clock;
    /** The accounts with an upload in a slot or in the queue. */
    private final Set<UUID> uploading = ConcurrentHashMap.newKeySet();
    /** When each account's attempts of the last hour were made, oldest first. Guarded by itself. */
    private final Map<UUID, Deque<Instant>> attempts = new HashMap<>();

    /** @param hourlyAttempts attempts one account may make in any hour; zero switches this limit off */
    public UploadGate(UploadSlots slots, int hourlyAttempts, Clock clock) {
        if (hourlyAttempts < 0) {
            throw new IllegalArgumentException("The hourly upload attempts of an account cannot be negative");
        }
        this.slots = slots;
        this.hourlyAttempts = hourlyAttempts;
        this.clock = clock;
    }

    /**
     * Takes a slot for the account's upload, waiting for one like {@link UploadSlots#acquire()}. An account
     * that already has an upload here, or no attempt left, is refused without waiting.
     */
    public Admission admit(UUID accountId) {
        if (!uploading.add(accountId)) {
            throw new RefusedException(Refusal.ALREADY_UPLOADING, MediaErrorCode.SERVICE_UNAVAILABLE,
                    "Your previous upload is still in progress. Please try again shortly.", null);
        }
        UploadSlots.Slot slot = null;
        boolean admitted = false;
        try {
            Optional<Duration> wait = untilNextAttempt(accountId);
            if (wait.isPresent()) {
                throw new RefusedException(Refusal.HOURLY_LIMIT, MediaErrorCode.RATE_LIMITED,
                        "Too many uploads within an hour. Please try again later.", wait.get());
            }
            slot = slots.acquire().orElseThrow(() -> new RefusedException(Refusal.NO_SLOT,
                    MediaErrorCode.SERVICE_UNAVAILABLE, "Uploads are busy right now. Please try again shortly.",
                    null));
            countAttempt(accountId);
            admitted = true;
        } finally {
            // Whatever failed, a full heap included: what is not given back here stays taken until a restart.
            if (!admitted) {
                if (slot != null) {
                    slot.close();
                }
                uploading.remove(accountId);
            }
        }
        UploadSlots.Slot taken = slot;
        return () -> {
            taken.close();
            uploading.remove(accountId);
        };
    }

    /** How long until the account has an attempt left; empty when it has one. */
    private Optional<Duration> untilNextAttempt(UUID accountId) {
        synchronized (attempts) {
            Deque<Instant> made = attempts.get(accountId);
            if (made == null) {
                return Optional.empty();
            }
            Instant windowStart = clock.instant().minus(WINDOW);
            forgetUntil(windowStart, made);
            return made.size() < hourlyAttempts
                    ? Optional.empty()
                    : Optional.of(Duration.between(windowStart, made.getFirst()));
        }
    }

    private void countAttempt(UUID accountId) {
        if (hourlyAttempts == 0) {
            // Nothing on record, nothing to refuse.
            return;
        }
        synchronized (attempts) {
            Instant now = clock.instant();
            // Every account's, so that those of an account that never comes back go too.
            attempts.values().removeIf(made -> {
                forgetUntil(now.minus(WINDOW), made);
                return made.isEmpty();
            });
            attempts.computeIfAbsent(accountId, id -> new ArrayDeque<>()).addLast(now);
        }
    }

    private static void forgetUntil(Instant windowStart, Deque<Instant> made) {
        while (!made.isEmpty() && !made.getFirst().isAfter(windowStart)) {
            made.removeFirst();
        }
    }

    /** How many accounts have attempts on record. */
    int accountsOnRecord() {
        synchronized (attempts) {
            return attempts.size();
        }
    }

    /** An upload that may run; closing it gives its slot and the account's place back. */
    public interface Admission extends AutoCloseable {

        @Override
        void close();
    }

    /** Why an upload was not let in. */
    public enum Refusal {
        /** Every slot stayed taken for as long as an upload waits. */
        NO_SLOT,
        /** The account has another upload in a slot or in the queue. */
        ALREADY_UPLOADING,
        /** The account made as many attempts within the hour as it may. */
        HOURLY_LIMIT
    }

    /** The upload was not let in, and nothing of it was looked at. */
    public static final class RefusedException extends MediaException {

        private final Refusal refusal;

        private RefusedException(Refusal refusal, MediaErrorCode errorCode, String message, Duration retryAfter) {
            super(errorCode, message, retryAfter);
            this.refusal = refusal;
        }

        public Refusal refusal() {
            return refusal;
        }
    }
}
