package com.parkio.aivalidation.infrastructure.vision;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

class VisionImageRenditionTest {

    @Test
    void downscalesHighResolutionPhoneImageUnderByteCap() {
        byte[] source = VisionTestImages.jpeg(4000, 3000); // 12MP class
        assertThat(source.length).isGreaterThan(100_000);

        VisionImageRendition.Result result = VisionImageRendition.prepare(
                source, "image/jpeg", 40_000_000L, 8000, 1536, 0.85f, 1_500_000L);

        assertThat(result.bytes().length).isLessThanOrEqualTo(1_500_000);
        assertThat(Math.max(result.width(), result.height())).isLessThanOrEqualTo(1536);
        assertThat(result.originalWidth()).isEqualTo(4000);
        assertThat(result.originalHeight()).isEqualTo(3000);
        assertThat(result.contentType()).isEqualTo("image/jpeg");
        assertThat(result.bytes()[0] & 0xFF).isEqualTo(0xFF);
        assertThat(result.bytes()[1] & 0xFF).isEqualTo(0xD8);
    }

    @Test
    void largePhotosDecodeWithinTheBudgetButNeverBelowTheTarget() {
        assertThat(VisionImageRendition.subsamplingFor(640, 480, 1536)).isEqualTo(1);
        assertThat(VisionImageRendition.subsamplingFor(2000, 1500, 1536)).isEqualTo(1);
        // 12 MP phone photo: 2000x1500 decoded, still above the 1536 px target.
        assertThat(VisionImageRendition.subsamplingFor(4000, 3000, 1536)).isEqualTo(2);
        // 38.9 MP: 2400x1800 instead of the full 117 MB raster.
        assertThat(VisionImageRendition.subsamplingFor(7200, 5400, 1536)).isEqualTo(3);
        // A long strip: the budget alone would go below the target edge; the target wins.
        assertThat(VisionImageRendition.subsamplingFor(8000, 1000, 1536)).isEqualTo(2);
        // Square 9 MP: subsampling by 2 would fall under the target, so it decodes in full
        // (bounded anyway: below twice the target on each edge).
        assertThat(VisionImageRendition.subsamplingFor(3000, 3000, 1536)).isEqualTo(1);
        for (int[] size : new int[][] {{8000, 5000}, {6324, 6324}, {7999, 4999}}) {
            int step = VisionImageRendition.subsamplingFor(size[0], size[1], 1536);
            long pixels = (long) ((size[0] + step - 1) / step) * ((size[1] + step - 1) / step);
            assertThat(pixels).as("%dx%d", size[0], size[1])
                    .isLessThanOrEqualTo(VisionImageRendition.DECODE_PIXEL_BUDGET);
            assertThat(Math.max(size[0], size[1]) / step).isGreaterThanOrEqualTo(1536);
        }
    }

    @Test
    void smallImageIsNotUpscaled() {
        byte[] source = VisionTestImages.jpeg(640, 480);
        VisionImageRendition.Result result = VisionImageRendition.prepare(
                source, "image/jpeg", 40_000_000L, 8000, 1536, 0.85f, 1_500_000L);
        assertThat(result.width()).isEqualTo(640);
        assertThat(result.height()).isEqualTo(480);
    }

    @Test
    void decompressionBombDimensionsAreRejected() {
        // Encode a small JPEG then ask decoder limits that the fixture would exceed after
        // claiming huge dimensions — use a real large canvas under a tight pixel budget.
        byte[] source = VisionTestImages.jpeg(2000, 2000);
        assertThatThrownBy(() -> VisionImageRendition.prepare(
                source, "image/jpeg", 1_000_000L, 8000, 1536, 0.85f, 1_500_000L))
                .isInstanceOf(MediaContentException.class)
                .extracting(ex -> ((MediaContentException) ex).reason())
                .isEqualTo(MediaContentException.Reason.TOO_LARGE);
    }

    @Test
    void emptyPayloadIsRejected() {
        assertThatThrownBy(() -> VisionImageRendition.prepare(
                new byte[0], "image/jpeg", 40_000_000L, 8000, 1536, 0.85f, 1_500_000L))
                .isInstanceOf(MediaContentException.class);
    }

    @Test
    void aPhotoThatCannotBeDecodedIsReportedAsUndecodableNotAsAnOutage() {
        byte[] valid = VisionTestImages.jpeg(800, 600);
        byte[] truncated = java.util.Arrays.copyOf(valid, 40);
        byte[] garbage = "not an image at all".getBytes(java.nio.charset.StandardCharsets.US_ASCII);
        for (byte[] source : new byte[][] {new byte[0], truncated, garbage}) {
            assertThatThrownBy(() -> VisionImageRendition.prepare(
                    source, "image/jpeg", 40_000_000L, 8000, 1536, 0.85f, 1_500_000L))
                    .isInstanceOfSatisfying(MediaContentException.class, ex ->
                            assertThat(ex.reason()).isEqualTo(MediaContentException.Reason.UNDECODABLE));
        }
    }

    @Test
    void unsupportedPayloadIsRejected() {
        assertThatThrownBy(() -> VisionImageRendition.prepare(
                new byte[] {1, 2, 3, 4}, "image/gif", 40_000_000L, 8000, 1536, 0.85f, 1_500_000L))
                .isInstanceOf(MediaContentException.class);
    }
}
