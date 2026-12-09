package com.parkio.media.application.port;

/**
 * Raised for an image that is intact, but would take more memory or more passes to decode than
 * one upload is given. Unlike other failures the uploader can do something about it: the same
 * photo made smaller, or saved again, is accepted.
 */
public class ImageDecodeLimitException extends ImageNormalizationException {

    public ImageDecodeLimitException(String message) {
        super(message);
    }
}
