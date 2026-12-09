package com.parkio.media.infrastructure.image;

import com.parkio.media.application.MediaUploadConstraints;
import com.parkio.media.application.port.ImageNormalizer.NormalizedImage;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import javax.imageio.ImageIO;

/**
 * Entry point of a JVM started by {@link ImageIoImageNormalizerTest} with a small heap: normalizes
 * one photo of the given content type on several threads at once and prints what was stored (the
 * image and its small copy). An
 * {@link OutOfMemoryError} ends it with a non-zero exit code.
 */
public final class SmallHeapNormalization {

    private SmallHeapNormalization() {
    }

    public static void main(String[] args) throws Exception {
        byte[] photo = Files.readAllBytes(Path.of(args[0]));
        String contentType = args[1];
        int threads = Integer.parseInt(args[2]);
        ImageIoImageNormalizer normalizer = new ImageIoImageNormalizer(new MediaUploadConstraints(
                Set.of("image/jpeg", "image/png"), 10L * 1024 * 1024, 8000, 8000, 40_000_000L, 0));
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        try {
            List<Future<NormalizedImage>> results = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                results.add(pool.submit(() -> normalizer.normalize(photo, contentType)));
            }
            for (Future<NormalizedImage> result : results) {
                BufferedImage stored = ImageIO.read(new ByteArrayInputStream(result.get().content()));
                System.out.println("stored " + stored.getWidth() + "x" + stored.getHeight());
                if (result.get().small() != null) {
                    BufferedImage small = ImageIO.read(new ByteArrayInputStream(result.get().small()));
                    System.out.println("small " + small.getWidth() + "x" + small.getHeight());
                }
            }
        } finally {
            pool.shutdownNow();
        }
    }
}
