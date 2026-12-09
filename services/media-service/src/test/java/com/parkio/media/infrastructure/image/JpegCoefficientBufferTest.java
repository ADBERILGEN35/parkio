package com.parkio.media.infrastructure.image;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.media.testsupport.TestImages;
import java.util.Arrays;
import org.junit.jupiter.api.Test;

class JpegCoefficientBufferTest {

    /** Chroma is halved both ways: six blocks of 64 sixteen-bit coefficients for every 16 x 16 pixels. */
    private static final long BYTES_PER_UNIT = 6 * 64 * 2;

    @Test
    void aJpegStoredInOneScanBuffersNothing() {
        assertThat(JpegCoefficientBuffer.bytes(TestImages.photoJpeg(640, 480))).isZero();
    }

    @Test
    void aProgressiveJpegBuffersEveryCoefficientInWholeCodingUnits() {
        assertThat(JpegCoefficientBuffer.bytes(TestImages.progressivePhotoJpeg(640, 480)))
                .isEqualTo(40 * 30 * BYTES_PER_UNIT);
        assertThat(JpegCoefficientBuffer.bytes(TestImages.progressivePhotoJpeg(641, 481)))
                .isEqualTo(41 * 31 * BYTES_PER_UNIT);
    }

    @Test
    void aJpegWhoseFirstScanLacksAComponentIsBufferedToo() {
        byte[] jpeg = TestImages.photoJpeg(640, 480);
        int scan = 2;
        while ((jpeg[scan + 1] & 0xFF) != 0xDA) {
            scan += 2 + (((jpeg[scan + 2] & 0xFF) << 8) | (jpeg[scan + 3] & 0xFF));
        }
        jpeg[scan + 4] = 1;

        assertThat(JpegCoefficientBuffer.bytes(jpeg)).isEqualTo(40 * 30 * BYTES_PER_UNIT);
    }

    @Test
    void headersThatCannotBeFollowedAreNeverTakenForASmallImage() {
        byte[] jpeg = TestImages.photoJpeg(640, 480);
        byte[] restartMarkerBeforeTheFrame = jpeg.clone();
        restartMarkerBeforeTheFrame[3] = (byte) 0xD0;

        assertThat(JpegCoefficientBuffer.bytes(Arrays.copyOf(jpeg, 40))).isEqualTo(Long.MAX_VALUE);
        assertThat(JpegCoefficientBuffer.bytes(restartMarkerBeforeTheFrame)).isEqualTo(Long.MAX_VALUE);
    }
}
