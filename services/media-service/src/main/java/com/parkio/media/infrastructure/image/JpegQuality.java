package com.parkio.media.infrastructure.image;

import javax.imageio.plugins.jpeg.JPEGQTable;

/**
 * Tells from a JPEG's headers how finely it was rounded, as the quality (0 to 1) the JPEG writer takes.
 * Written again with that quality a photo keeps its size and loses next to nothing; a higher one does not
 * bring back what the first rounding removed, it only takes more bytes.
 */
final class JpegQuality {

    /** Where the steps of a table belong in rows of eight, in the order a file stores them. */
    private static final int[] ZIGZAG = {
            0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
            12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
            35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
            58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63};

    private JpegQuality() {
    }

    /**
     * The lowest quality, in whole hundredths, that rounds no part of the picture's brightness more
     * coarsely than {@code jpeg} did. It is the quality the JPEG was written with when its encoder scaled
     * the standard's table, as libjpeg does; other tables lead to a somewhat higher one. {@code highest}
     * when not even that is fine enough, and when there is no table to be read.
     */
    static float of(byte[] jpeg, float highest) {
        int[] sent = brightnessSteps(jpeg);
        if (sent == null) {
            return highest;
        }
        for (int hundredths = 1; hundredths < Math.round(highest * 100); hundredths++) {
            float quality = hundredths / 100f;
            if (nowhereCoarser(writtenSteps(quality), sent)) {
                return quality;
            }
        }
        return highest;
    }

    private static boolean nowhereCoarser(int[] steps, int[] than) {
        for (int i = 0; i < steps.length; i++) {
            if (steps[i] > than[i]) {
                return false;
            }
        }
        return true;
    }

    /** The table the JPEG writer rounds brightness with: the standard's, scaled the way the writer does it. */
    private static int[] writtenSteps(float quality) {
        float scale = quality < 0.5f ? 0.5f / quality : 2f - 2f * quality;
        return JPEGQTable.K1Luminance.getScaledInstance(scale, true).getTable();
    }

    /**
     * The first table of the file in rows of eight, or null when the headers cannot be followed to it
     * or it is not table 0 with steps of eight bits.
     */
    private static int[] brightnessSteps(byte[] jpeg) {
        int offset = 2;
        while (offset + 4 <= jpeg.length && (jpeg[offset] & 0xFF) == 0xFF) {
            int marker = jpeg[offset + 1] & 0xFF;
            if (marker == 0xFF) {
                // A fill byte before the marker.
                offset++;
                continue;
            }
            // Markers that carry no length and do not belong here, and the start of the picture's data.
            if (marker <= 0x01 || (marker >= 0xD0 && marker <= 0xDA)) {
                return null;
            }
            int length = ((jpeg[offset + 2] & 0xFF) << 8) | (jpeg[offset + 3] & 0xFF);
            int end = offset + 2 + length;
            if (marker == 0xDB) {
                boolean readable = length >= 3 + ZIGZAG.length && end <= jpeg.length && jpeg[offset + 4] == 0;
                return readable ? inRows(jpeg, offset + 5) : null;
            }
            offset = end;
        }
        return null;
    }

    private static int[] inRows(byte[] jpeg, int first) {
        int[] steps = new int[ZIGZAG.length];
        for (int i = 0; i < steps.length; i++) {
            steps[ZIGZAG[i]] = jpeg[first + i] & 0xFF;
        }
        return steps;
    }
}
