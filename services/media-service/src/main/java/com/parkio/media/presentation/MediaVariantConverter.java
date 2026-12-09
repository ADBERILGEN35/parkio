package com.parkio.media.presentation;

import com.parkio.media.application.MediaVariant;
import org.springframework.core.convert.converter.Converter;
import org.springframework.stereotype.Component;

/**
 * Reads the {@code variant} query parameter ({@code original} or {@code small}). Any other value
 * fails the conversion and is answered {@code 400 MALFORMED_REQUEST}.
 */
@Component
public class MediaVariantConverter implements Converter<String, MediaVariant> {

    @Override
    public MediaVariant convert(String source) {
        return MediaVariant.fromWireName(source);
    }
}
