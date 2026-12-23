package com.parkio.media.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.OptionalLong;
import org.junit.jupiter.api.Test;

/** The startup decision on upload slots is visible as gauges, with the figures it was made from. */
class UploadSlotGaugesTest {

    private static final long MIB = 1024 * 1024;

    /** 768 MB at the 65 % of the other services: 12 MiB left outside the heap, one slot of two configured. */
    @Test
    void theGaugesCarryTheSlotsTheConfiguredCountAndTheHeadroomOutsideTheHeap() {
        SimpleMeterRegistry registry = register(OptionalLong.of(768 * MIB));

        assertThat(gauge(registry, "parkio.media.upload.slots")).isEqualTo(1.0);
        assertThat(gauge(registry, "parkio.media.upload.slots.configured")).isEqualTo(2.0);
        assertThat(gauge(registry, "parkio.media.upload.offheap.headroom")).isEqualTo((double) (12 * MIB));
        assertThat(gauge(registry, "parkio.media.upload.offheap.required")).isEqualTo((double) (44 * MIB));
        assertThat(registry.get("parkio.media.upload.offheap.headroom").gauge().getId().getBaseUnit())
                .isEqualTo("bytes");
    }

    @Test
    void withoutAKnownMemoryLimitTheHeadroomIsAbsentAndTheSlotsAreStillReported() {
        SimpleMeterRegistry registry = register(OptionalLong.empty());

        assertThat(gauge(registry, "parkio.media.upload.slots")).isEqualTo(2.0);
        assertThat(gauge(registry, "parkio.media.upload.slots.configured")).isEqualTo(2.0);
        assertThat(gauge(registry, "parkio.media.upload.offheap.required")).isEqualTo((double) (44 * MIB));
        assertThat(registry.find("parkio.media.upload.offheap.headroom").gauge()).isNull();
    }

    private static SimpleMeterRegistry register(OptionalLong memoryBytes) {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        MediaInfrastructureConfig.registerUploadSlotGauges(registry,
                MediaInfrastructureConfig.uploadSlotDecision(2, 500 * MIB, 10 * MIB, memoryBytes, 8));
        return registry;
    }

    private static double gauge(SimpleMeterRegistry registry, String name) {
        return registry.get(name).gauge().value();
    }
}
