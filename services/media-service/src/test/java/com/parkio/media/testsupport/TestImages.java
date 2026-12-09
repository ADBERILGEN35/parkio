package com.parkio.media.testsupport;

import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import javax.imageio.ImageIO;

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
        return write("jpeg", image);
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
