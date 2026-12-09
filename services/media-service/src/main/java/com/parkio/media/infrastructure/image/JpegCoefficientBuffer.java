package com.parkio.media.infrastructure.image;

/**
 * Works out from a JPEG's headers how much memory its decoder takes outside the Java heap. A JPEG
 * stored in one scan is decoded row by row. One stored in several scans (a progressive one) has
 * every coefficient held until the last scan is read: sixteen bits a sample, about three bytes a
 * pixel for a colour photo, whatever size the image is decoded to.
 */
final class JpegCoefficientBuffer {

    private static final int BYTES_PER_BLOCK = 64 * 2;

    private JpegCoefficientBuffer() {
    }

    /**
     * Bytes of coefficients the decoder holds for {@code jpeg}: zero when the headers prove a
     * single scan, {@link Long#MAX_VALUE} when they cannot be followed, so that such a file is
     * never taken for a small one.
     */
    static long bytes(byte[] jpeg) {
        long frameBytes = -1;
        int frameComponents = 0;
        boolean progressive = false;
        int offset = 2;
        while (offset + 4 <= jpeg.length && (jpeg[offset] & 0xFF) == 0xFF) {
            int marker = jpeg[offset + 1] & 0xFF;
            if (marker == 0xFF) {
                // A fill byte before the marker.
                offset++;
                continue;
            }
            int length = u16(jpeg, offset + 2);
            int end = offset + 2 + length;
            // Restart, start and end markers carry no length; none belongs before the first scan.
            boolean bare = marker <= 0x01 || (marker >= 0xD0 && marker <= 0xD9);
            if (bare || length < 2 || end > jpeg.length) {
                break;
            }
            if (isFrameHeader(marker)) {
                frameComponents = length >= 8 ? jpeg[offset + 9] & 0xFF : 0;
                if (frameBytes >= 0 || length != 8 + 3 * frameComponents) {
                    break;
                }
                frameBytes = frameBytes(jpeg, offset, frameComponents);
                progressive = marker != 0xC0 && marker != 0xC1;
            } else if (marker == 0xDA) {
                if (frameBytes < 0 || length < 3) {
                    break;
                }
                // The decoder buffers when the first scan does not carry every component.
                int scanComponents = jpeg[offset + 4] & 0xFF;
                return progressive || scanComponents < frameComponents ? frameBytes : 0;
            }
            offset = end;
        }
        return Long.MAX_VALUE;
    }

    private static boolean isFrameHeader(int marker) {
        return marker >= 0xC0 && marker <= 0xCF && marker != 0xC4 && marker != 0xC8 && marker != 0xCC;
    }

    /** Coefficients of every component, each rounded up to whole coding units as the decoder allocates them. */
    private static long frameBytes(byte[] jpeg, int frame, int components) {
        int height = u16(jpeg, frame + 5);
        int width = u16(jpeg, frame + 7);
        int widest = 1;
        int tallest = 1;
        int blocksPerUnit = 0;
        for (int component = 0; component < components; component++) {
            int sampling = jpeg[frame + 11 + 3 * component] & 0xFF;
            int horizontal = sampling >> 4;
            int vertical = sampling & 0x0F;
            widest = Math.max(widest, horizontal);
            tallest = Math.max(tallest, vertical);
            blocksPerUnit += horizontal * vertical;
        }
        long units = (long) Math.ceilDiv(width, 8 * widest) * Math.ceilDiv(height, 8 * tallest);
        return units * blocksPerUnit * BYTES_PER_BLOCK;
    }

    private static int u16(byte[] bytes, int offset) {
        return ((bytes[offset] & 0xFF) << 8) | (bytes[offset + 1] & 0xFF);
    }
}
