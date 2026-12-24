package com.parkio.media.infrastructure.image;

import com.parkio.media.application.MediaUploadConstraints;
import com.parkio.media.application.port.ImageDecodeLimitException;
import com.parkio.media.application.port.ImageNormalizationException;
import com.parkio.media.application.port.ImageNormalizer;
import com.parkio.media.application.port.ImageTooSmallException;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.AffineTransform;
import java.awt.image.BufferedImage;
import java.awt.image.DataBuffer;
import java.awt.image.SampleModel;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Iterator;
import java.util.Set;
import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageReadParam;
import javax.imageio.ImageReader;
import javax.imageio.ImageTypeSpecifier;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.event.IIOReadUpdateListener;
import javax.imageio.stream.ImageInputStream;
import javax.imageio.stream.ImageOutputStream;
import javax.imageio.stream.MemoryCacheImageInputStream;
import org.springframework.stereotype.Component;

/**
 * Normalizes user-uploaded images into server-generated JPEG bytes. Re-encoding from
 * pixels strips EXIF/GPS/device metadata and avoids storing the original structure.
 *
 * <p>The heap one image takes does not grow with its pixel count: the source is decoded
 * subsampled into a fixed budget, drawn once (upright, scaled to the stored size) onto a
 * canvas of at most {@link #MAX_OUTPUT_EDGE} squared, and that canvas is encoded, together with
 * a small copy of it ({@link #SMALL_EDGE}) for lists and previews. What the JPEG
 * decoder takes outside the heap, and the passes it makes over an image, are bounded as well.
 */
@Component
public class ImageIoImageNormalizer implements ImageNormalizer {

    static final String OUTPUT_CONTENT_TYPE = "image/jpeg";

    /** Longest edge of a stored image; a larger photo is scaled down to it. */
    static final int MAX_OUTPUT_EDGE = 2048;

    /** Heap the decoded source pixels may take: a 12.5-megapixel photo at three bytes a pixel. */
    static final long DECODE_BUDGET_BYTES = 36L * 1024 * 1024;

    /**
     * Memory outside the heap the JPEG decoder may take for one image. It holds every coefficient
     * of a JPEG stored in several scans (a progressive one), about three bytes a pixel: such a
     * photo of 12.5 megapixels fits, a larger one is refused.
     */
    static final long COEFFICIENT_BUDGET_BYTES = 36L * 1024 * 1024;

    /**
     * An image stored in this many passes or more is refused. The decoder draws the whole image
     * again for every scan of a progressive JPEG, and a few kilobytes can hold thousands of scans.
     */
    static final int PASS_LIMIT = 32;

    /** Longest edge of the small copy stored beside the image, for lists and previews. */
    public static final int SMALL_EDGE = 512;

    /** Quality of a stored photo at most: a JPEG that was sent with less keeps its own ({@link JpegQuality}). */
    private static final float HIGHEST_STORED_QUALITY = 0.90f;

    /** Quality of a stored image that was sent without any loss, a PNG. */
    private static final float LOSSLESS_STORED_QUALITY = 0.85f;

    private static final float SMALL_QUALITY = 0.80f;

    /** Three times the largest encoded output (a full canvas of noise): it is buffered, grown and copied. */
    private static final long ENCODE_BUDGET_BYTES = 12L * 1024 * 1024;

    /**
     * Most heap one {@link #normalize} call takes: decoded pixels, the canvas and the encoder's
     * output. The copy of the upload the decoder reads from is released before the last two exist.
     * The small copy is drawn after the decoded pixels are released: the canvas, its halves (at
     * most 5.3 MiB) and both encodings then take well under this bound.
     */
    public static final long WORST_CASE_HEAP_BYTES =
            DECODE_BUDGET_BYTES + 4L * MAX_OUTPUT_EDGE * MAX_OUTPUT_EDGE + ENCODE_BUDGET_BYTES;

    /**
     * Most memory outside the heap one {@link #normalize} call takes: the coefficients of a JPEG
     * stored in several scans, up to their budget, and the decoder's other buffers. 42 MiB were
     * measured for such a JPEG at the budget, 9 MiB for a 39-megapixel JPEG stored in one scan.
     */
    public static final long WORST_CASE_OFF_HEAP_BYTES = COEFFICIENT_BUDGET_BYTES + 8L * 1024 * 1024;

    /** Raster types Java2D samples in place; any other is first copied whole to four bytes a pixel. */
    private static final Set<Integer> DRAWN_IN_PLACE = Set.of(
            BufferedImage.TYPE_3BYTE_BGR, BufferedImage.TYPE_4BYTE_ABGR, BufferedImage.TYPE_BYTE_GRAY);

    private final MediaUploadConstraints constraints;

    public ImageIoImageNormalizer(MediaUploadConstraints constraints) {
        this.constraints = constraints;
    }

    @Override
    public NormalizedImage normalize(byte[] content, String detectedContentType) {
        BufferedImage stored = uprightCanvas(content, detectedContentType);
        float quality = "image/jpeg".equals(detectedContentType)
                ? JpegQuality.of(content, HIGHEST_STORED_QUALITY) : LOSSLESS_STORED_QUALITY;
        byte[] storedJpeg = writeJpeg(stored, quality);
        return new NormalizedImage(storedJpeg, OUTPUT_CONTENT_TYPE, smallCopy(stored));
    }

    /** The decoded pixels are unreachable once this returns: the small copy is drawn from the canvas. */
    private BufferedImage uprightCanvas(byte[] content, String detectedContentType) {
        int orientation = "image/jpeg".equals(detectedContentType) ? JpegExifOrientationReader.readOrientation(content) : 1;
        return render(decode(content, detectedContentType), orientation);
    }

    /**
     * The stored image scaled to a longest edge of {@link #SMALL_EDGE}, or null when it is no larger.
     * It is halved first while it is more than twice that size: one bilinear pass blends only two by
     * two pixels, so a single larger step would skip most of them.
     */
    static byte[] smallCopy(BufferedImage stored) {
        if (Math.max(stored.getWidth(), stored.getHeight()) <= SMALL_EDGE) {
            return null;
        }
        BufferedImage current = stored;
        while (Math.max(current.getWidth(), current.getHeight()) > 2 * SMALL_EDGE) {
            current = scaled(current, Math.ceilDiv(current.getWidth(), 2), Math.ceilDiv(current.getHeight(), 2));
        }
        double scale = (double) SMALL_EDGE / Math.max(current.getWidth(), current.getHeight());
        BufferedImage small = scaled(current,
                Math.max(1, (int) Math.round(current.getWidth() * scale)),
                Math.max(1, (int) Math.round(current.getHeight() * scale)));
        return writeJpeg(small, SMALL_QUALITY);
    }

    private static BufferedImage scaled(BufferedImage source, int width, int height) {
        BufferedImage output = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        Graphics2D graphics = output.createGraphics();
        try {
            graphics.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            graphics.drawImage(source, 0, 0, width, height, null);
        } finally {
            graphics.dispose();
        }
        return output;
    }

    private BufferedImage decode(byte[] content, String detectedContentType) {
        // Read from memory, not through the temporary file ImageIO would set up: the readers look
        // for the next marker one byte at a time, and megabytes of that take seconds from a file.
        try (ImageInputStream input = new MemoryCacheImageInputStream(new ByteArrayInputStream(content))) {
            Iterator<ImageReader> readers = ImageIO.getImageReadersByMIMEType(detectedContentType);
            if (!readers.hasNext()) {
                throw new ImageNormalizationException("No ImageIO reader for " + detectedContentType);
            }
            ImageReader reader = readers.next();
            try {
                reader.setInput(input, true, true);
                // Read from the header: nothing is allocated for a photo above the limits.
                int width = reader.getWidth(0);
                int height = reader.getHeight(0);
                if (constraints.exceedsImageLimits(width, height)) {
                    throw new ImageNormalizationException("Image dimensions exceed configured limits");
                }
                // The decoded photo has these dimensions; its orientation only swaps them.
                if (constraints.belowMinimumShortEdge(width, height)) {
                    throw new ImageTooSmallException("Image is smaller than the minimum size");
                }
                if ("image/jpeg".equals(detectedContentType)
                        && JpegCoefficientBuffer.bytes(content) > COEFFICIENT_BUDGET_BYTES) {
                    throw new ImageDecodeLimitException("JPEG stored in several scans exceeds the decoder budget");
                }
                Iterator<ImageTypeSpecifier> types = reader.getImageTypes(0);
                if (!types.hasNext()) {
                    throw new ImageNormalizationException("Unsupported image type");
                }
                int step = subsampling(width, height, bytesPerPixel(types.next()));
                ImageReadParam param = reader.getDefaultReadParam();
                param.setSourceSubsampling(step, step, 0, 0);
                param.setSourceProgressivePasses(0, PASS_LIMIT);
                PassCounter passes = new PassCounter();
                reader.addIIOReadUpdateListener(passes);
                BufferedImage image = reader.read(0, param);
                if (image == null) {
                    throw new ImageNormalizationException("ImageIO returned no image");
                }
                if (passes.started >= PASS_LIMIT) {
                    throw new ImageDecodeLimitException("Image is stored in too many passes");
                }
                return image;
            } finally {
                reader.dispose();
            }
        } catch (IOException | RuntimeException ex) {
            if (ex instanceof ImageNormalizationException normalizationException) {
                throw normalizationException;
            }
            throw new ImageNormalizationException("Unable to decode image", ex);
        }
    }

    /**
     * Smallest subsampling step that keeps the decoded pixels inside the budget and within twice
     * the stored size: the drawing pass blends two by two source pixels, so it would skip the
     * rest anyway.
     */
    static int subsampling(int width, int height, int bytesPerPixel) {
        int step = Math.max(1, Math.ceilDiv(Math.max(width, height), 2 * MAX_OUTPUT_EDGE));
        while ((long) Math.ceilDiv(width, step) * Math.ceilDiv(height, step) * bytesPerPixel > DECODE_BUDGET_BYTES) {
            step++;
        }
        return step;
    }

    /** Heap one decoded pixel takes, including the copy Java2D makes of a type it cannot sample in place. */
    private static int bytesPerPixel(ImageTypeSpecifier type) {
        SampleModel samples = type.getSampleModel();
        int raster = samples.getNumDataElements() * DataBuffer.getDataTypeSize(samples.getDataType()) / 8;
        return DRAWN_IN_PLACE.contains(type.getBufferedImageType()) ? raster : raster + 4;
    }

    /**
     * Draws the decoded pixels once, upright and scaled to the stored size (never enlarged), onto
     * an opaque white canvas: the only raster besides the decoded one.
     */
    private static BufferedImage render(BufferedImage source, int orientation) {
        int width = source.getWidth();
        int height = source.getHeight();
        boolean quarterTurn = orientation >= 5 && orientation <= 8;
        int uprightWidth = quarterTurn ? height : width;
        int uprightHeight = quarterTurn ? width : height;
        double scale = Math.min(1.0, (double) MAX_OUTPUT_EDGE / Math.max(uprightWidth, uprightHeight));
        int outputWidth = Math.max(1, (int) Math.round(uprightWidth * scale));
        int outputHeight = Math.max(1, (int) Math.round(uprightHeight * scale));

        AffineTransform transform = AffineTransform.getScaleInstance(
                (double) outputWidth / uprightWidth, (double) outputHeight / uprightHeight);
        transform.concatenate(upright(orientation, width, height));

        BufferedImage output = new BufferedImage(outputWidth, outputHeight, BufferedImage.TYPE_INT_RGB);
        Graphics2D graphics = output.createGraphics();
        try {
            graphics.setColor(Color.WHITE);
            graphics.fillRect(0, 0, outputWidth, outputHeight);
            graphics.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            graphics.drawImage(source, transform, null);
        } finally {
            graphics.dispose();
        }
        return output;
    }

    /** Maps the stored pixel grid to the upright one for an EXIF orientation (1 to 8). */
    private static AffineTransform upright(int orientation, int width, int height) {
        return switch (orientation) {
            case 2 -> new AffineTransform(-1, 0, 0, 1, width, 0);
            case 3 -> new AffineTransform(-1, 0, 0, -1, width, height);
            case 4 -> new AffineTransform(1, 0, 0, -1, 0, height);
            case 5 -> new AffineTransform(0, 1, 1, 0, 0, 0);
            case 6 -> new AffineTransform(0, 1, -1, 0, height, 0);
            case 7 -> new AffineTransform(0, -1, -1, 0, height, width);
            case 8 -> new AffineTransform(0, -1, 1, 0, 0, width);
            default -> new AffineTransform();
        };
    }

    /** Counts the passes the decoder makes over an image; it stops by itself at {@link #PASS_LIMIT}. */
    private static final class PassCounter implements IIOReadUpdateListener {

        private int started;

        @Override
        public void passStarted(ImageReader source, BufferedImage image, int pass, int minPass, int maxPass,
                                int minX, int minY, int periodX, int periodY, int[] bands) {
            started++;
        }

        @Override
        public void imageUpdate(ImageReader source, BufferedImage image, int minX, int minY, int width,
                                int height, int periodX, int periodY, int[] bands) {
        }

        @Override
        public void passComplete(ImageReader source, BufferedImage image) {
        }

        @Override
        public void thumbnailPassStarted(ImageReader source, BufferedImage thumbnail, int pass, int minPass,
                                         int maxPass, int minX, int minY, int periodX, int periodY, int[] bands) {
        }

        @Override
        public void thumbnailUpdate(ImageReader source, BufferedImage thumbnail, int minX, int minY, int width,
                                    int height, int periodX, int periodY, int[] bands) {
        }

        @Override
        public void thumbnailPassComplete(ImageReader source, BufferedImage thumbnail) {
        }
    }

    private static byte[] writeJpeg(BufferedImage image, float quality) {
        Iterator<ImageWriter> writers = ImageIO.getImageWritersByMIMEType(OUTPUT_CONTENT_TYPE);
        if (!writers.hasNext()) {
            throw new ImageNormalizationException("No ImageIO writer for " + OUTPUT_CONTENT_TYPE);
        }
        ImageWriter writer = writers.next();
        try (ByteArrayOutputStream out = new ByteArrayOutputStream();
             ImageOutputStream imageOut = ImageIO.createImageOutputStream(out)) {
            writer.setOutput(imageOut);
            ImageWriteParam param = writer.getDefaultWriteParam();
            if (param.canWriteCompressed()) {
                param.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
                param.setCompressionQuality(quality);
            }
            writer.write(null, new IIOImage(image, null, null), param);
            imageOut.flush();
            return out.toByteArray();
        } catch (IOException ex) {
            throw new ImageNormalizationException("Unable to encode normalized JPEG", ex);
        } finally {
            writer.dispose();
        }
    }
}
