package com.parkio.media.infrastructure.storage;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import org.junit.jupiter.api.Test;

/** A browser may keep a stored photo no longer than an access link lives, and never in a shared cache. */
class ObjectCacheControlTest {

    @Test
    void aStoredPhotoMayBeCachedOnlyAsLongAsALinkLives() {
        assertThat(MinioMediaStorageAdapter.objectCacheControl(Duration.ofMinutes(5))).isEqualTo("private, max-age=300");
        assertThat(MinioMediaStorageAdapter.objectCacheControl(Duration.ofSeconds(90))).isEqualTo("private, max-age=90");
    }

    @Test
    void aLifetimeBelowOneSecondStillGivesAValidHeader() {
        assertThat(MinioMediaStorageAdapter.objectCacheControl(Duration.ofMillis(500))).isEqualTo("private, max-age=1");
    }
}
