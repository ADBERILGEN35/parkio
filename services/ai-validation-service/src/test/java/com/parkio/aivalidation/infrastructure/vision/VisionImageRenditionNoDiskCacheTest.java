package com.parkio.aivalidation.infrastructure.vision;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * The rendition must not depend on a writable temp directory: in the container {@code /tmp} is
 * a small tmpfs, and a full one must neither fail a readable photo nor be reported as a photo
 * that cannot be decoded. Runs in a forked JVM whose {@code java.io.tmpdir} does not exist, so
 * ImageIO's default file cache cannot be created there.
 */
class VisionImageRenditionNoDiskCacheTest {

    @Test
    void aReadablePhotoIsPreparedWithoutAWritableTempDirectory(@TempDir Path dir) throws Exception {
        Path source = dir.resolve("photo.jpg");
        Files.write(source, VisionTestImages.jpeg(2000, 1500));
        Path missingTmp = dir.resolve("no-such-tmp");
        Path output = dir.resolve("child.log");

        // The test classpath is too long for a Windows command line: pass it in an argument file.
        Path argFile = dir.resolve("classpath.args");
        String classpath = System.getProperty("java.class.path").replace('\\', '/');
        Files.writeString(argFile, "-cp \"" + classpath + "\"", StandardCharsets.UTF_8);
        String java = ProcessHandle.current().info().command().orElse("java");
        Process child = new ProcessBuilder(List.of(
                java, "-Xmx128m", "-Djava.awt.headless=true", "-Djava.io.tmpdir=" + missingTmp,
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
        assertThat(log).as("child output").contains("rendition 1536x1152");
        assertThat(child.exitValue()).as("child exit code; output:%n%s", log).isZero();
        assertThat(Files.exists(missingTmp)).isFalse();
    }

    /** Entry point of the forked JVM: prints the rendition size or the failure reason. */
    public static final class Child {
        public static void main(String[] args) throws IOException {
            byte[] source = Files.readAllBytes(Path.of(args[0]));
            try {
                VisionImageRendition.Result result = VisionImageRendition.prepare(
                        source, "image/jpeg", 40_000_000L, 8000, 1536, 0.85f, 1_572_864L);
                System.out.println("rendition " + result.width() + "x" + result.height());
            } catch (MediaContentException ex) {
                System.out.println("failed " + ex.reason() + ": " + ex.getMessage());
                System.exit(1);
            }
        }
    }
}
