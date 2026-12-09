package com.parkio.media.application;

import java.time.Duration;
import java.util.Optional;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/**
 * Bounds how many uploads are processed at once. An upload in flight holds its file, the decoded
 * photo, the decoder's memory outside the heap and up to two pooled database connections (its
 * transaction and a ledger or rejection write), so the slots are sized to the heap and to the
 * memory outside it and kept under the connection pool. A slot is taken before the file is read
 * and before any transaction starts: an upload waiting for its turn holds none of these.
 */
public final class UploadSlots {

    private final Semaphore slots;
    private final Duration maxWait;

    public UploadSlots(int count, Duration maxWait) {
        if (count < 1 || maxWait == null || maxWait.isNegative()) {
            throw new IllegalArgumentException("Upload slots need a positive count and a non-negative wait");
        }
        this.slots = new Semaphore(count, true);
        this.maxWait = maxWait;
    }

    /**
     * The largest count up to {@code configured} whose worst case takes no more than half the
     * heap, fits into {@code offHeapBytes} (the memory left for uploads outside the heap) and
     * leaves the connection pool at least one connection for other requests; never below one.
     */
    public static int fitting(int configured, long heapBytes, long heapBytesPerUpload,
            long offHeapBytes, long offHeapBytesPerUpload, int connectionPoolSize) {
        long byHeap = heapBytes / 2 / heapBytesPerUpload;
        long byOffHeap = offHeapBytes / offHeapBytesPerUpload;
        long byPool = (connectionPoolSize - 1) / 2;
        return (int) Math.max(1, Math.min(Math.min(configured, byHeap), Math.min(byOffHeap, byPool)));
    }

    /** Takes a slot, waiting for one up to the configured time; empty when none came free. */
    public Optional<Slot> acquire() {
        try {
            if (slots.tryAcquire(maxWait.toMillis(), TimeUnit.MILLISECONDS)) {
                return Optional.of(slots::release);
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
        return Optional.empty();
    }

    /** A taken slot; closing it gives the slot back. */
    public interface Slot extends AutoCloseable {

        @Override
        void close();
    }
}
