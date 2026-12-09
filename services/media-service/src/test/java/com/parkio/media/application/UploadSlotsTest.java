package com.parkio.media.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.media.infrastructure.image.ImageIoImageNormalizer;
import java.time.Duration;
import org.junit.jupiter.api.Test;

class UploadSlotsTest {

    private static final long MIB = 1024 * 1024;
    /** As the service computes it: the normalizer's worst case, the 10 MB file and one copy of it. */
    private static final long WORST_CASE_PER_UPLOAD = ImageIoImageNormalizer.WORST_CASE_HEAP_BYTES + 2 * 10 * MIB;

    @Test
    void theProductionHeapCarriesTwoUploadsAndTheLocalStackOne() {
        // 768 MB container at MaxRAMPercentage 65, pool of 8; the local stack runs -Xmx224m.
        assertThat(UploadSlots.fitting(2, 499 * MIB, WORST_CASE_PER_UPLOAD, 8)).isEqualTo(2);
        assertThat(UploadSlots.fitting(2, 224 * MIB, WORST_CASE_PER_UPLOAD, 8)).isEqualTo(1);
    }

    @Test
    void aConfiguredCountAboveWhatTheHeapOrThePoolCarriesIsLowered() {
        assertThat(UploadSlots.fitting(8, 499 * MIB, WORST_CASE_PER_UPLOAD, 20)).isEqualTo(2);
        assertThat(UploadSlots.fitting(8, 4096 * MIB, WORST_CASE_PER_UPLOAD, 8)).isEqualTo(3);
        assertThat(UploadSlots.fitting(8, 4096 * MIB, WORST_CASE_PER_UPLOAD, 4)).isEqualTo(1);
    }

    @Test
    void thereIsAlwaysOneSlot() {
        assertThat(UploadSlots.fitting(2, 64 * MIB, WORST_CASE_PER_UPLOAD, 1)).isEqualTo(1);
    }

    @Test
    void anUploadGetsNoSlotWhileEveryOneIsTakenAndGetsOneAfterARelease() {
        UploadSlots slots = new UploadSlots(1, Duration.ofMillis(20));
        UploadSlots.Slot taken = slots.acquire().orElseThrow();

        assertThat(slots.acquire()).isEmpty();

        taken.close();
        assertThat(slots.acquire()).isPresent();
    }
}
