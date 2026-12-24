package com.parkio.media.infrastructure.image;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeout;

import com.parkio.media.application.MediaUploadConstraints;
import com.parkio.media.application.port.ImageDecodeLimitException;
import com.parkio.media.application.port.ImageNormalizationException;
import com.parkio.media.testsupport.TestImages;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.metadata.IIOMetadataNode;
import javax.imageio.plugins.jpeg.JPEGQTable;
import javax.imageio.stream.ImageInputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

class ImageIoImageNormalizerTest {

    private static final Map<Character, Color> COLOURS = Map.of(
            'R', Color.RED, 'G', Color.GREEN, 'B', Color.BLUE, 'Y', Color.YELLOW);

    private final ImageIoImageNormalizer normalizer = new ImageIoImageNormalizer(new MediaUploadConstraints(
            Set.of("image/jpeg", "image/png"), 10L * 1024 * 1024, 8000, 8000, 40_000_000L, 0));

    @Test
    void aPhotoLargerThanTheStoredSizeIsScaledToALongestEdgeOf2048() throws IOException {
        byte[] photo = TestImages.withExifOrientation(TestImages.photoJpeg(4000, 3000), 6);

        BufferedImage stored = decode(normalizer.normalize(photo, "image/jpeg").content());

        assertThat(stored.getWidth()).isEqualTo(1536);
        assertThat(stored.getHeight()).isEqualTo(2048);
    }

    @Test
    void aPhotoWithinTheStoredSizeKeepsItsDimensions() throws IOException {
        BufferedImage stored = decode(normalizer.normalize(TestImages.photoJpeg(1600, 1200), "image/jpeg").content());

        assertThat(stored.getWidth()).isEqualTo(1600);
        assertThat(stored.getHeight()).isEqualTo(1200);
    }

    /**
     * The phone app sends 0.75, the web 0.85. Stored with a higher quality the photo took 1.45 and 1.18 times the
     * bytes that were sent and was no better: what the upload had rounded away does not come back.
     */
    @ParameterizedTest
    @ValueSource(floats = {0.75f, 0.85f})
    void aPhotoIsStoredWithTheQualityItWasSentWith(float quality) throws IOException {
        byte[] photo = TestImages.detailedJpeg(1600, 1200, quality);

        byte[] stored = normalizer.normalize(TestImages.withExifOrientation(photo, 1), "image/jpeg").content();

        assertThat((double) stored.length / photo.length).as("stored size against the size sent").isBetween(0.9, 1.15);
        assertThat(brightnessSteps(stored)).isEqualTo(brightnessSteps(photo));
        assertThat(new String(stored, StandardCharsets.ISO_8859_1)).doesNotContain("Exif");
    }

    @Test
    void aPhotoSentWithAHigherQualityIsStoredWith90Percent() throws IOException {
        byte[] stored = normalizer.normalize(TestImages.detailedJpeg(640, 480, 0.98f), "image/jpeg").content();

        assertThat(brightnessSteps(stored)).isEqualTo(brightnessSteps(TestImages.detailedJpeg(64, 48, 0.90f)));
    }

    @Test
    void anImageThatIsNotAJpegIsStoredWith85Percent() throws IOException {
        byte[] stored = normalizer.normalize(TestImages.deepPng(640, 480), "image/png").content();

        assertThat(brightnessSteps(stored)).isEqualTo(brightnessSteps(TestImages.detailedJpeg(64, 48, 0.85f)));
    }

    /** No quality fits such a table without rounding a part of the picture more coarsely than the upload did. */
    @ParameterizedTest
    @ValueSource(ints = {16, 0})
    void aPhotoWithAnOddOrBrokenTableIsStoredWith90Percent(int step) throws IOException {
        int[] steps = new int[64];
        Arrays.fill(steps, step);
        byte[] photo = TestImages.withFirstQuantisationTable(TestImages.detailedJpeg(640, 480, 0.75f), steps);

        byte[] stored = normalizer.normalize(photo, "image/jpeg").content();

        assertThat(brightnessSteps(stored)).isEqualTo(brightnessSteps(TestImages.detailedJpeg(64, 48, 0.90f)));
    }

    @Test
    void aSmallCopyIsMadeUprightWithALongestEdgeOf512() throws IOException {
        byte[] photo = TestImages.withExifOrientation(TestImages.photoJpeg(4000, 3000), 6);

        BufferedImage small = decode(normalizer.normalize(photo, "image/jpeg").small());

        assertThat(small.getWidth()).isEqualTo(384);
        assertThat(small.getHeight()).isEqualTo(512);
    }

    @Test
    void aSmallCopyKeepsTheColoursOfTheImage() throws IOException {
        byte[] photo = TestImages.withExifOrientation(fourColourJpeg(1280, 640), 1);

        BufferedImage small = decode(normalizer.normalize(photo, "image/jpeg").small());

        assertThat(small.getWidth()).isEqualTo(512);
        assertThat(small.getHeight()).isEqualTo(256);
        assertColour(small, 128, 64, 'R');
        assertColour(small, 384, 64, 'G');
        assertColour(small, 128, 192, 'B');
        assertColour(small, 384, 192, 'Y');
    }

    @Test
    void aPhotoNoLargerThanTheSmallCopyGetsNone() {
        assertThat(normalizer.normalize(TestImages.photoJpeg(512, 384), "image/jpeg").small()).isNull();
        assertThat(normalizer.normalize(TestImages.photoJpeg(513, 384), "image/jpeg").small()).isNotNull();
    }

    @Test
    void decodedPixelsStayInsideTheBudgetWhateverTheSizeAndDepth() {
        assertThat(ImageIoImageNormalizer.subsampling(4080, 3060, 3)).isEqualTo(1);
        assertThat(ImageIoImageNormalizer.subsampling(7200, 5400, 3)).isEqualTo(2);
        // A 16-bit RGBA PNG: eight bytes a pixel and four more for the copy Java2D draws from.
        assertThat(ImageIoImageNormalizer.subsampling(8000, 5000, 12)).isEqualTo(4);
    }

    @Test
    void aProgressivePhotoWithinTheDecoderBudgetIsStoredLikeAnyOther() throws IOException {
        byte[] photo = TestImages.progressivePhotoJpeg(4000, 3000);

        BufferedImage stored = decode(normalizer.normalize(photo, "image/jpeg").content());

        assertThat(stored.getWidth()).isEqualTo(2048);
        assertThat(stored.getHeight()).isEqualTo(1536);
    }

    /** The decoder would hold 49 MiB of coefficients for it outside the heap. */
    @Test
    void aProgressivePhotoBeyondTheDecoderBudgetIsRefused() {
        byte[] photo = TestImages.progressivePhotoJpeg(4800, 3600);

        assertThatThrownBy(() -> normalizer.normalize(photo, "image/jpeg"))
                .isInstanceOf(ImageDecodeLimitException.class);
    }

    @Test
    void aJpegStoredInMoreScansThanADecoderShouldRedrawIsRefused() throws IOException {
        byte[] photo = TestImages.progressivePhotoJpeg(64, 48);
        byte[] thirtyScans = TestImages.withRepeatedScan(photo, 20);
        byte[] threeThousandScans = TestImages.withRepeatedScan(photo, 3000);

        assertThat(decode(normalizer.normalize(thirtyScans, "image/jpeg").content()).getWidth()).isEqualTo(64);
        assertThatThrownBy(() -> normalizer.normalize(threeThousandScans, "image/jpeg"))
                .isInstanceOf(ImageDecodeLimitException.class);
    }

    /** Only a photo that could be stored smaller is told so: an unreadable one is not over a limit. */
    @Test
    void aPhotoThatCannotBeDecodedIsNotReportedAsOverTheDecoderLimits() {
        byte[] notAnImage = {(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 1, 2, 3, 4, 5};

        assertThatThrownBy(() -> normalizer.normalize(notAnImage, "image/jpeg"))
                .isInstanceOf(ImageNormalizationException.class)
                .isNotInstanceOf(ImageDecodeLimitException.class);
    }

    /**
     * The decoder stops at the pass limit; the rest of the file must not cost much either. The
     * reader looks for the end of the image there one byte at a time, which took seconds for
     * these four megabytes of further scans while every such byte was read from a temporary file.
     */
    @Test
    void scansAfterThePassLimitAreNotWorkedThrough() {
        byte[] hundredThousandScans = TestImages.withRepeatedScan(TestImages.progressivePhotoJpeg(64, 48), 100_000);

        assertTimeout(Duration.ofSeconds(3), () -> assertThatThrownBy(
                () -> normalizer.normalize(hundredThousandScans, "image/jpeg"))
                .isInstanceOf(ImageDecodeLimitException.class));
    }

    /**
     * The fixture's quadrants are red, green, blue and yellow (top left, top right, bottom left,
     * bottom right); {@code corners} names the colours the upright image must show in that order.
     */
    @ParameterizedTest
    @CsvSource({
            "1, RGBY, 64, 32",
            "2, GRYB, 64, 32",
            "3, YBGR, 64, 32",
            "4, BYRG, 64, 32",
            "5, RBGY, 32, 64",
            "6, BRYG, 32, 64",
            "7, YGBR, 32, 64",
            "8, GYRB, 32, 64"})
    void everyExifOrientationIsStoredUpright(int orientation, String corners, int width, int height)
            throws IOException {
        byte[] photo = TestImages.withExifOrientation(fourColourJpeg(), orientation);

        BufferedImage stored = decode(normalizer.normalize(photo, "image/jpeg").content());

        assertThat(stored.getWidth()).isEqualTo(width);
        assertThat(stored.getHeight()).isEqualTo(height);
        assertColour(stored, width / 4, height / 4, corners.charAt(0));
        assertColour(stored, 3 * width / 4, height / 4, corners.charAt(1));
        assertColour(stored, width / 4, 3 * height / 4, corners.charAt(2));
        assertColour(stored, 3 * width / 4, 3 * height / 4, corners.charAt(3));
    }

    /**
     * One upload slot is given {@link ImageIoImageNormalizer#WORST_CASE_HEAP_BYTES} of heap: the
     * largest photos of each kind, with their small copy, are stored in a JVM whose whole heap is
     * that budget.
     */
    @ParameterizedTest
    @CsvSource({
            "large.jpg, image/jpeg, stored 1536x2048, small 384x512",
            "deep.png, image/png, stored 2000x1500, small 512x384",
            "progressive.jpg, image/jpeg, stored 2048x1536, small 512x384"})
    void oneUploadSlotStoresThePhotoAndItsSmallCopyInsideItsHeapBudget(String name, String contentType,
            String stored, String small, @TempDir Path directory) throws Exception {
        byte[] content = switch (name) {
            case "large.jpg" -> TestImages.withExifOrientation(TestImages.photoJpeg(7200, 5400), 6);
            case "deep.png" -> TestImages.deepPng(2000, 1500);
            default -> TestImages.progressivePhotoJpeg(4080, 3060);
        };
        Path photo = Files.write(directory.resolve(name), content);
        long heapMiB = ImageIoImageNormalizer.WORST_CASE_HEAP_BYTES / (1024 * 1024);

        assertThat(heapMiB).isEqualTo(64);
        assertThat(normalizedInAFork(photo, contentType, heapMiB + "m", 1)).containsExactly(stored, small);
    }

    /** Two 39-megapixel photos at once in a heap smaller than the decoded pixels of both. */
    @Test
    void largePhotosNormalizedAtOnceFitInASmallHeap(@TempDir Path directory) throws Exception {
        Path photo = Files.write(directory.resolve("large.jpg"),
                TestImages.withExifOrientation(TestImages.photoJpeg(7200, 5400), 6));

        assertThat(storedByTwoAtOnceInASmallHeap(photo, "image/jpeg")).containsOnly("stored 1536x2048");
    }

    /** Sixteen bits a channel with transparency fill the decode budget at three megapixels. */
    @Test
    void deepPngsNormalizedAtOnceFitInASmallHeap(@TempDir Path directory) throws Exception {
        Path photo = Files.write(directory.resolve("deep.png"), TestImages.deepPng(2000, 1500));

        assertThat(storedByTwoAtOnceInASmallHeap(photo, "image/png")).containsOnly("stored 2000x1500");
    }

    /** The largest progressive photo the decoder takes; it is decoded at full size. */
    @Test
    void progressivePhotosAtTheDecoderBudgetNormalizedAtOnceFitInASmallHeap(@TempDir Path directory)
            throws Exception {
        Path photo = Files.write(directory.resolve("progressive.jpg"), TestImages.progressivePhotoJpeg(4080, 3060));

        assertThat(storedByTwoAtOnceInASmallHeap(photo, "image/jpeg")).containsOnly("stored 2048x1536");
    }

    /** What two threads stored of one photo at once in a JVM with a heap of 160 MiB. */
    private static List<String> storedByTwoAtOnceInASmallHeap(Path photo, String contentType) throws Exception {
        List<String> stored = normalizedInAFork(photo, contentType, "160m", 2).stream()
                .filter(line -> line.startsWith("stored ")).toList();
        assertThat(stored).hasSize(2);
        return stored;
    }

    /** What {@code threads} threads stored of one photo at once (image and small copy) in a JVM with that heap. */
    private static List<String> normalizedInAFork(Path photo, String contentType, String heap, int threads)
            throws Exception {
        String classpath = Path.of(ImageIoImageNormalizer.class.getProtectionDomain().getCodeSource()
                .getLocation().toURI()) + System.getProperty("path.separator")
                + Path.of(SmallHeapNormalization.class.getProtectionDomain().getCodeSource().getLocation().toURI());
        Process fork = new ProcessBuilder(
                Path.of(System.getProperty("java.home"), "bin", "java").toString(), "-Xmx" + heap,
                "-cp", classpath, SmallHeapNormalization.class.getName(), photo.toString(), contentType,
                String.valueOf(threads))
                .redirectErrorStream(true)
                .start();
        String output = new String(fork.getInputStream().readAllBytes(), StandardCharsets.UTF_8);

        assertThat(fork.waitFor(2, TimeUnit.MINUTES)).isTrue();
        assertThat(fork.exitValue()).as(output).isZero();
        return output.lines().filter(line -> line.startsWith("stored ") || line.startsWith("small ")).toList();
    }

    private static byte[] fourColourJpeg() throws IOException {
        return fourColourJpeg(64, 32);
    }

    private static byte[] fourColourJpeg(int width, int height) throws IOException {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        Graphics2D graphics = image.createGraphics();
        try {
            fill(graphics, 'R', 0, 0, width / 2, height / 2);
            fill(graphics, 'G', width / 2, 0, width / 2, height / 2);
            fill(graphics, 'B', 0, height / 2, width / 2, height / 2);
            fill(graphics, 'Y', width / 2, height / 2, width / 2, height / 2);
        } finally {
            graphics.dispose();
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, "jpeg", out);
        return out.toByteArray();
    }

    private static void fill(Graphics2D graphics, char colour, int x, int y, int width, int height) {
        graphics.setColor(COLOURS.get(colour));
        graphics.fillRect(x, y, width, height);
    }

    private static void assertColour(BufferedImage image, int x, int y, char expected) {
        Color actual = new Color(image.getRGB(x, y));
        Color colour = COLOURS.get(expected);
        int distance = Math.abs(actual.getRed() - colour.getRed())
                + Math.abs(actual.getGreen() - colour.getGreen())
                + Math.abs(actual.getBlue() - colour.getBlue());
        assertThat(distance).as("pixel %d,%d is %s, expected %s", x, y, actual, colour).isLessThan(60);
    }

    /** The first quantisation table of the JPEG as ImageIO reads it. */
    private static int[] brightnessSteps(byte[] jpeg) throws IOException {
        ImageReader reader = ImageIO.getImageReadersByMIMEType("image/jpeg").next();
        try (ImageInputStream input = ImageIO.createImageInputStream(new ByteArrayInputStream(jpeg))) {
            reader.setInput(input);
            IIOMetadataNode metadata = (IIOMetadataNode) reader.getImageMetadata(0)
                    .getAsTree("javax_imageio_jpeg_image_1.0");
            IIOMetadataNode table = (IIOMetadataNode) metadata.getElementsByTagName("dqtable").item(0);
            return ((JPEGQTable) table.getUserObject()).getTable();
        } finally {
            reader.dispose();
        }
    }

    private static BufferedImage decode(byte[] jpeg) throws IOException {
        return ImageIO.read(new ByteArrayInputStream(jpeg));
    }
}
