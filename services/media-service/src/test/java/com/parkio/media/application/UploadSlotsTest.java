package com.parkio.media.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.media.infrastructure.image.ImageIoImageNormalizer;
import java.time.Duration;
import org.junit.jupiter.api.Test;

class UploadSlotsTest {

    private static final long MIB = 1024 * 1024;
    /** As the service computes it: the normalizer's worst case, the 10 MB file and one copy of it. */
    private static final long HEAP_PER_UPLOAD = ImageIoImageNormalizer.WORST_CASE_HEAP_BYTES + 2 * 10 * MIB;
    /** Megabytes outside the heap that bound nothing here. */
    private static final long AMPLE = 4096;

    @Test
    void aHeapOf499MegabytesCarriesTwoUploadsAndOneOf224One() {
        assertThat(fitting(2, 499, AMPLE, 8)).isEqualTo(2);
        assertThat(fitting(2, 224, AMPLE, 8)).isEqualTo(1);
    }

    @Test
    void aConfiguredCountAboveWhatTheHeapOrThePoolCarriesIsLowered() {
        assertThat(fitting(8, 499, AMPLE, 20)).isEqualTo(2);
        assertThat(fitting(8, 4096, AMPLE, 8)).isEqualTo(3);
        assertThat(fitting(8, 4096, AMPLE, 4)).isEqualTo(1);
    }

    /** One upload takes up to 44 MiB outside the heap. */
    @Test
    void aConfiguredCountAboveWhatTheMemoryOutsideTheHeapCarriesIsLowered() {
        assertThat(fitting(8, 4096, 100, 20)).isEqualTo(2);
        assertThat(fitting(8, 4096, 44, 20)).isEqualTo(1);
    }

    @Test
    void thereIsAlwaysOneSlot() {
        assertThat(fitting(2, 64, AMPLE, 1)).isEqualTo(1);
        assertThat(fitting(2, 4096, 0, 8)).isEqualTo(1);
    }

    @Test
    void anUploadGetsNoSlotWhileEveryOneIsTakenAndGetsOneAfterARelease() {
        UploadSlots slots = new UploadSlots(1, Duration.ofMillis(20));
        UploadSlots.Slot taken = slots.acquire().orElseThrow();

        assertThat(slots.acquire()).isEmpty();

        taken.close();
        assertThat(slots.acquire()).isPresent();
    }

    private static int fitting(int configured, long heapMib, long offHeapMib, int connectionPoolSize) {
        return UploadSlots.fitting(configured, heapMib * MIB, HEAP_PER_UPLOAD, offHeapMib * MIB,
                ImageIoImageNormalizer.WORST_CASE_OFF_HEAP_BYTES, connectionPoolSize);
    }
}
