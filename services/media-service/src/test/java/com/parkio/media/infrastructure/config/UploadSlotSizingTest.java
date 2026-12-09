package com.parkio.media.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.OptionalLong;
import org.junit.jupiter.api.Test;

/**
 * The upload slots an instance starts with, from the figures of the deployments: its heap, its
 * memory limit and a connection pool of eight, with two slots configured and the 10 MB file limit.
 */
class UploadSlotSizingTest {

    private static final long MIB = 1024 * 1024;

    /** 768 MB at a 65 % heap leaves 13 MiB outside the heap after the JVM's share: less than one upload's 44. */
    @Test
    void theHostedContainerCarriesOneUploadAtATime() {
        assertThat(slots(499, OptionalLong.of(768 * MIB))).isEqualTo(1);
    }

    @Test
    void theSameContainerWithMoreMemoryOrASmallerHeapShareCarriesTwo() {
        // 1024 MB at 65 %, and 768 MB at 55 %.
        assertThat(slots(665, OptionalLong.of(1024 * MIB))).isEqualTo(2);
        assertThat(slots(422, OptionalLong.of(768 * MIB))).isEqualTo(2);
    }

    /** 640 MB with -Xmx224m: the heap carries one upload, the memory outside it would carry more. */
    @Test
    void theLocalStackIsBoundByItsHeap() {
        assertThat(slots(224, OptionalLong.of(640 * MIB))).isEqualTo(1);
    }

    @Test
    void withoutAKnownMemoryLimitOnlyTheHeapAndThePoolAreChecked() {
        assertThat(slots(499, OptionalLong.empty())).isEqualTo(2);
        assertThat(slots(224, OptionalLong.empty())).isEqualTo(1);
    }

    private static int slots(long heapMib, OptionalLong memoryBytes) {
        return MediaInfrastructureConfig.uploadSlotCount(2, heapMib * MIB, 10 * MIB, memoryBytes, 8);
    }
}
