package com.parkio.media.infrastructure.image;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.media.testsupport.TestImages;
import java.io.ByteArrayOutputStream;
import java.util.Arrays;
import org.junit.jupiter.api.Test;

class JpegQualityTest {

    private static final float HIGHEST = 0.90f;

    /** The brightness table of the JPEG standard, in the order a file stores it. */
    private static final int[] STANDARD = {
            16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40,
            26, 24, 22, 22, 24, 49, 35, 37, 29, 40, 58, 51, 61, 60, 57, 51,
            56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81, 87,
            95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99};

    private final byte[] jpeg = TestImages.detailedJpeg(64, 48, 0.75f);

    @Test
    void theQualityTheWriterWasGivenIsRead() {
        for (int percent = 1; percent <= 89; percent++) {
            byte[] written = TestImages.detailedJpeg(16, 16, percent / 100f);

            assertThat(JpegQuality.of(written, HIGHEST)).as("written with %d", percent).isEqualTo(percent / 100f);
        }
    }

    /** libjpeg scales the table in whole numbers, the writer here in fractions: a few steps differ by one. */
    @Test
    void theQualityLibjpegWasGivenIsRead() {
        for (int percent = 50; percent <= 89; percent++) {
            byte[] sent = withSteps(libjpegSteps(percent));

            assertThat(JpegQuality.of(sent, HIGHEST)).as("sent with %d", percent).isEqualTo(percent / 100f);
        }
    }

    @Test
    void aQualityAboveTheHighestIsReadAsTheHighest() {
        for (int percent = 90; percent <= 100; percent++) {
            assertThat(JpegQuality.of(withSteps(libjpegSteps(percent)), HIGHEST)).isEqualTo(HIGHEST);
        }
    }

    /** One step finer than the rest of the table asks for: read as a higher quality, never as a lower one. */
    @Test
    void aTableOfItsOwnIsReadAsTheQualityThatRoundsNothingMoreCoarsely() {
        int[] finerInOnePlace = libjpegSteps(75);
        finerInOnePlace[0] = 5;

        assertThat(JpegQuality.of(withSteps(finerInOnePlace), HIGHEST)).isEqualTo(0.83f);
    }

    @Test
    void anOddTableIsReadAsTheHighestQuality() {
        int[] flat = new int[64];
        Arrays.fill(flat, 16);

        assertThat(JpegQuality.of(withSteps(flat), HIGHEST)).isEqualTo(HIGHEST);
        assertThat(JpegQuality.of(withSteps(new int[64]), HIGHEST)).as("steps of zero").isEqualTo(HIGHEST);
        assertThat(JpegQuality.of(withTableNumber(0x01), HIGHEST)).as("table 1 first").isEqualTo(HIGHEST);
        assertThat(JpegQuality.of(withTableNumber(0x10), HIGHEST)).as("steps of sixteen bits").isEqualTo(HIGHEST);
    }

    @Test
    void segmentsAndFillBytesBeforeTheTableAreSkipped() {
        byte[] withExif = TestImages.withExifOrientation(jpeg, 1);
        ByteArrayOutputStream filled = new ByteArrayOutputStream();
        filled.write(jpeg, 0, 2);
        filled.write(0xFF);
        filled.write(0xFF);
        filled.write(jpeg, 2, jpeg.length - 2);

        assertThat(JpegQuality.of(withExif, HIGHEST)).isEqualTo(0.75f);
        assertThat(JpegQuality.of(filled.toByteArray(), HIGHEST)).isEqualTo(0.75f);
    }

    @Test
    void headersThatDoNotLeadToATableAreReadAsTheHighestQuality() {
        int table = tableOffset(jpeg);
        byte[] shortTable = jpeg.clone();
        shortTable[table + 3] = 40;
        byte[] scanBeforeTheTable = jpeg.clone();
        scanBeforeTheTable[3] = (byte) 0xDA;
        byte[] restartBeforeTheTable = jpeg.clone();
        restartBeforeTheTable[3] = (byte) 0xD0;

        for (int length = 0; length < table + 2 + 67; length++) {
            assertThat(JpegQuality.of(Arrays.copyOf(jpeg, length), HIGHEST)).as("cut off after %d", length)
                    .isEqualTo(HIGHEST);
        }
        assertThat(JpegQuality.of(shortTable, HIGHEST)).isEqualTo(HIGHEST);
        assertThat(JpegQuality.of(scanBeforeTheTable, HIGHEST)).isEqualTo(HIGHEST);
        assertThat(JpegQuality.of(restartBeforeTheTable, HIGHEST)).isEqualTo(HIGHEST);
    }

    private byte[] withSteps(int[] steps) {
        return TestImages.withFirstQuantisationTable(jpeg, steps);
    }

    /** The first byte of a table: its number, and in the upper half whether its steps take sixteen bits. */
    private byte[] withTableNumber(int number) {
        byte[] output = jpeg.clone();
        output[tableOffset(jpeg) + 4] = (byte) number;
        return output;
    }

    private static int tableOffset(byte[] jpeg) {
        int offset = 2;
        while ((jpeg[offset + 1] & 0xFF) != 0xDB) {
            offset += 2 + (((jpeg[offset + 2] & 0xFF) << 8) | (jpeg[offset + 3] & 0xFF));
        }
        return offset;
    }

    /** The table libjpeg writes for a quality of 50 percent and more. */
    private static int[] libjpegSteps(int percent) {
        return Arrays.stream(STANDARD).map(step -> Math.clamp((step * (200 - 2 * percent) + 50) / 100, 1, 255)).toArray();
    }
}
