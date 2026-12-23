package com.parkio.media.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.OptionalLong;
import org.junit.jupiter.api.Test;

/**
 * The upload slots an instance starts with, from the figures of the deployments: its memory limit,
 * the heap the JVM takes from it (the share, rounded up to 2 MiB) and a connection pool of eight,
 * with two slots configured and the 10 MB file limit.
 */
class UploadSlotSizingTest {

    private static final long MIB = 1024 * 1024;

    /** 768 MB at 65 %: 12 MiB are left outside the heap after the JVM's share, less than one upload's 44. */
    @Test
    void theCommonHeapShareLeavesRoomForOneUploadAtATime() {
        assertThat(slots(500, OptionalLong.of(768 * MIB))).isEqualTo(1);
    }

    @Test
    void theSameContainerWithMoreMemoryOrASmallerHeapShareCarriesTwo() {
        // 1024 MB at 65 %, and 768 MB at 55 %; at 56 % the second upload no longer fits outside the heap.
        assertThat(slots(666, OptionalLong.of(1024 * MIB))).isEqualTo(2);
        assertThat(slots(424, OptionalLong.of(768 * MIB))).isEqualTo(2);
        // The hosted container: 768 MB at 50 %.
        assertThat(slots(384, OptionalLong.of(768 * MIB))).isEqualTo(2);
        assertThat(slots(432, OptionalLong.of(768 * MIB))).isEqualTo(1);
    }

    /** 640 MB with -Xmx224m: the heap carries one upload, the memory outside it would carry more. */
    @Test
    void theLocalStackIsBoundByItsHeap() {
        assertThat(slots(224, OptionalLong.of(640 * MIB))).isEqualTo(1);
    }

    @Test
    void withoutAKnownMemoryLimitOnlyTheHeapAndThePoolAreChecked() {
        assertThat(slots(500, OptionalLong.empty())).isEqualTo(2);
        assertThat(slots(224, OptionalLong.empty())).isEqualTo(1);
    }

    private static int slots(long heapMib, OptionalLong memoryBytes) {
        return MediaInfrastructureConfig.uploadSlotCount(2, heapMib * MIB, 10 * MIB, memoryBytes, 8);
    }
}
