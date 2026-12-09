package com.parkio.aivalidation.infrastructure.vision;

import static org.assertj.core.api.Assertions.assertThat;

import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.TimeUnit;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * A photo near the decode limit must be prepared in a heap far smaller than its full-size
 * raster (7200x5400 decodes to about 117 MB at full size). Runs in a forked JVM with a 96 MB
 * heap, so the memory needed is measured, not assumed.
 */
class VisionImageRenditionSmallHeapTest {

    private static final int WIDTH = 7200;
    private static final int HEIGHT = 5400;

    @Test
    void nearLimitPhotoIsPreparedInASmallHeap(@TempDir Path dir) throws Exception {
        Path source = dir.resolve("near-limit.jpg");
        writeColourJpeg(source, WIDTH, HEIGHT);
        Path output = dir.resolve("child.log");

        // The test classpath is too long for a Windows command line: pass it in an argument file.
        Path argFile = dir.resolve("classpath.args");
        String classpath = System.getProperty("java.class.path").replace('\\', '/');
        Files.writeString(argFile, "-cp \"" + classpath + "\"", StandardCharsets.UTF_8);
        String java = ProcessHandle.current().info().command().orElse("java");
        Process child = new ProcessBuilder(List.of(
                java, "-Xmx96m", "-XX:+UseSerialGC", "-XX:+ExitOnOutOfMemoryError", "-Djava.awt.headless=true",
                "@" + argFile, Child.class.getName(), source.toString()))
                .redirectErrorStream(true)
                .redirectOutput(output.toFile())
                .start();
        boolean finished = child.waitFor(120, TimeUnit.SECONDS);
        if (!finished) {
            child.destroyForcibly();
        }
        String log = Files.readString(output, StandardCharsets.UTF_8);

        assertThat(finished).as("child finished; output:%n%s", log).isTrue();
        assertThat(child.exitValue()).as("child exit code; output:%n%s", log).isZero();
        assertThat(log).contains("rendition 1536x1152 from 7200x5400");
    }

    private static void writeColourJpeg(Path target, int width, int height) throws IOException {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_3BYTE_BGR);
        Graphics2D g = image.createGraphics();
        try {
            g.setColor(new Color(40, 90, 40));
            g.fillRect(0, 0, width, height);
            g.setColor(new Color(200, 200, 200));
            g.fillRect(width / 8, height / 3, width * 3 / 4, height / 3);
        } finally {
            g.dispose();
        }
        if (!ImageIO.write(image, "jpeg", target.toFile())) {
            throw new IllegalStateException("JPEG writer unavailable");
        }
    }

    /** Entry point of the forked JVM: prepares the rendition with the production limits. */
    public static final class Child {
        public static void main(String[] args) throws IOException {
            byte[] source = Files.readAllBytes(Path.of(args[0]));
            VisionImageRendition.Result result = VisionImageRendition.prepare(
                    source, "image/jpeg", 40_000_000L, 8000, 1536, 0.85f, 1_572_864L);
            System.out.println("rendition " + result.width() + "x" + result.height()
                    + " from " + result.originalWidth() + "x" + result.originalHeight());
        }
    }
}
