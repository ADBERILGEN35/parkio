package com.parkio.media.testsupport;

import java.awt.AlphaComposite;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.Transparency;
import java.awt.color.ColorSpace;
import java.awt.image.BufferedImage;
import java.awt.image.ComponentColorModel;
import java.awt.image.DataBuffer;
import java.awt.image.WritableRaster;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Random;
import java.util.function.Consumer;
import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.stream.ImageOutputStream;

public final class TestImages {

    private TestImages() {
    }

    public static byte[] jpeg() {
        return jpeg(16, 16, 31);
    }

    public static byte[] jpeg(int width, int height, int seed) {
        return write("jpeg", image(width, height, seed));
    }

    /**
     * A colour JPEG of camera size. Drawn through an indexed raster, so the test JVM holds one
     * byte per pixel while the JPEG still decodes to three.
     */
    public static byte[] photoJpeg(int width, int height) {
        return write("jpeg", photo(width, height));
    }

    /** {@link #photoJpeg} stored progressively: ten scans, each over the whole image. */
    public static byte[] progressivePhotoJpeg(int width, int height) {
        return writeJpeg(photo(width, height), param -> param.setProgressiveMode(ImageWriteParam.MODE_DEFAULT));
    }

    /**
     * A JPEG of that quality (0 to 1) with detail at every scale, as a photo has it: its size depends on how
     * finely it is rounded, the size of a flat picture hardly does.
     */
    public static byte[] detailedJpeg(int width, int height, float quality) {
        return writeJpeg(detailed(width, height), param -> {
            param.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
            param.setCompressionQuality(quality);
        });
    }

    /** Noise of every size laid over each other, the finer the fainter; always the same picture. */
    private static BufferedImage detailed(int width, int height) {
        Random random = new Random(7);
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        Graphics2D graphics = image.createGraphics();
        try {
            graphics.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            for (int cell = 256; cell >= 1; cell /= 2) {
                BufferedImage noise = new BufferedImage(
                        Math.ceilDiv(width, cell), Math.ceilDiv(height, cell), BufferedImage.TYPE_INT_RGB);
                for (int y = 0; y < noise.getHeight(); y++) {
                    for (int x = 0; x < noise.getWidth(); x++) {
                        noise.setRGB(x, y, random.nextInt(0x1000000));
                    }
                }
                float share = cell == 256 ? 1f : (float) Math.min(0.5, 0.06 * Math.sqrt(cell));
                graphics.setComposite(AlphaComposite.SrcOver.derive(share));
                graphics.drawImage(noise, 0, 0, width, height, null);
            }
        } finally {
            graphics.dispose();
        }
        return image;
    }

    private static byte[] writeJpeg(BufferedImage image, Consumer<ImageWriteParam> settings) {
        ImageWriter writer = ImageIO.getImageWritersByMIMEType("image/jpeg").next();
        try (ByteArrayOutputStream bytes = new ByteArrayOutputStream();
             ImageOutputStream out = ImageIO.createImageOutputStream(bytes)) {
            writer.setOutput(out);
            ImageWriteParam param = writer.getDefaultWriteParam();
            settings.accept(param);
            writer.write(null, new IIOImage(image, null, null), param);
            out.flush();
            return bytes.toByteArray();
        } catch (IOException ex) {
            throw new IllegalStateException(ex);
        } finally {
            writer.dispose();
        }
    }

    /**
     * A PNG with transparency and sixteen bits a channel: the deepest pixel the service decodes,
     * eight bytes each.
     */
    public static byte[] deepPng(int width, int height) {
        ComponentColorModel model = new ComponentColorModel(ColorSpace.getInstance(ColorSpace.CS_sRGB), true, false,
                Transparency.TRANSLUCENT, DataBuffer.TYPE_USHORT);
        WritableRaster raster = model.createCompatibleWritableRaster(width, height);
        int[] translucentBlue = {40 << 8, 90 << 8, 160 << 8, 200 << 8};
        int[] row = new int[width * 4];
        for (int x = 0; x < width; x++) {
            System.arraycopy(translucentBlue, 0, row, x * 4, 4);
        }
        for (int y = 0; y < height; y++) {
            raster.setPixels(0, y, width, 1, row);
        }
        return write("png", new BufferedImage(model, raster, false, null));
    }

    /**
     * The progressive JPEG with its second scan stored {@code times} more times. Each copy sets
     * the same coefficients again: the picture is unchanged, only the decoder's work grows.
     */
    public static byte[] withRepeatedScan(byte[] jpeg, int times) {
        int firstEnd = endOfScan(jpeg, 2);
        int secondEnd = endOfScan(jpeg, firstEnd);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(jpeg, 0, secondEnd);
        for (int i = 0; i < times; i++) {
            out.write(jpeg, firstEnd, secondEnd - firstEnd);
        }
        out.write(jpeg, secondEnd, jpeg.length - secondEnd);
        return out.toByteArray();
    }

    /** Offset of the first marker after the image data of the next scan at or after {@code offset}. */
    private static int endOfScan(byte[] jpeg, int offset) {
        while ((jpeg[offset + 1] & 0xFF) != 0xDA) {
            offset += 2 + segmentLength(jpeg, offset);
        }
        offset += 2 + segmentLength(jpeg, offset);
        // Inside image data 0xFF is followed by zero or by a restart marker.
        while ((jpeg[offset] & 0xFF) != 0xFF || jpeg[offset + 1] == 0 || (jpeg[offset + 1] & 0xF8) == 0xD0) {
            offset++;
        }
        return offset;
    }

    private static int segmentLength(byte[] jpeg, int marker) {
        return ((jpeg[marker + 2] & 0xFF) << 8) | (jpeg[marker + 3] & 0xFF);
    }

    private static BufferedImage photo(int width, int height) {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_BYTE_INDEXED);
        Graphics2D graphics = image.createGraphics();
        try {
            graphics.setColor(new Color(40, 90, 160));
            graphics.fillRect(0, 0, width, height);
            graphics.setColor(new Color(200, 120, 40));
            graphics.fillRect(width / 4, height / 4, width / 2, height / 2);
        } finally {
            graphics.dispose();
        }
        return image;
    }

    /** The JPEG with its first quantisation table, the one for brightness, replaced; {@code steps} as stored in a file. */
    public static byte[] withFirstQuantisationTable(byte[] jpeg, int... steps) {
        byte[] output = jpeg.clone();
        int offset = 2;
        while ((output[offset + 1] & 0xFF) != 0xDB) {
            offset += 2 + segmentLength(output, offset);
        }
        for (int i = 0; i < 64; i++) {
            output[offset + 5 + i] = (byte) steps[i];
        }
        return output;
    }

    /** The JPEG with an EXIF segment that carries only the orientation tag. */
    public static byte[] withExifOrientation(byte[] jpeg, int orientation) {
        byte[] exif = {
                (byte) 0xFF, (byte) 0xE1, 0x00, 0x22,
                'E', 'x', 'i', 'f', 0, 0,
                'M', 'M', 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08,
                0x00, 0x01,
                0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, (byte) orientation, 0x00, 0x00,
                0x00, 0x00, 0x00, 0x00};
        byte[] output = new byte[jpeg.length + exif.length];
        System.arraycopy(jpeg, 0, output, 0, 2);
        System.arraycopy(exif, 0, output, 2, exif.length);
        System.arraycopy(jpeg, 2, output, 2 + exif.length, jpeg.length - 2);
        return output;
    }

    private static BufferedImage image(int width, int height, int seed) {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        Graphics2D graphics = image.createGraphics();
        try {
            graphics.setColor(new Color(seed));
            graphics.fillRect(0, 0, width, height);
            graphics.setColor(Color.WHITE);
            graphics.drawLine(0, 0, width - 1, height - 1);
        } finally {
            graphics.dispose();
        }
        return image;
    }

    private static byte[] write(String format, BufferedImage image) {
        try (ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            if (!ImageIO.write(image, format, out)) {
                throw new IllegalStateException("No ImageIO writer for " + format);
            }
            return out.toByteArray();
        } catch (IOException ex) {
            throw new IllegalStateException(ex);
        }
    }
}
