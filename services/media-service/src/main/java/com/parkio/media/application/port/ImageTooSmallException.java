package com.parkio.media.application.port;

/**
 * Raised for an intact image whose shorter side is below the configured minimum: too small to show
 * a parking spot to a person or to the automatic check. A larger photo of the same scene is accepted.
 */
public class ImageTooSmallException extends ImageNormalizationException {

    public ImageTooSmallException(String message) {
        super(message);
    }
}
