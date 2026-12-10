package com.parkio.media.presentation;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.media.domain.exception.MediaErrorCode;
import com.parkio.media.domain.exception.MediaException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

/** The statuses of the codes clients branch on: a too-small photo and a photo a spot still uses. */
class NewMediaErrorCodeStatusTest {

    private final GlobalExceptionHandler handler =
            new GlobalExceptionHandler(Clock.fixed(Instant.parse("2026-12-10T10:00:00Z"), ZoneOffset.UTC));

    @Test
    void aTooSmallPhotoAnswers422WithItsOwnCode() {
        var response = handler.handleMedia(new MediaException(MediaErrorCode.IMAGE_TOO_SMALL, "too small"));

        assertThat(response.getStatusCode().value()).isEqualTo(422);
        assertThat(response.getBody().code()).isEqualTo("IMAGE_TOO_SMALL");
    }

    @Test
    void aPhotoInUseAnswers409WithItsOwnCode() {
        var response = handler.handleMedia(new MediaException(MediaErrorCode.MEDIA_IN_USE, "in use"));

        assertThat(response.getStatusCode().value()).isEqualTo(409);
        assertThat(response.getBody().code()).isEqualTo("MEDIA_IN_USE");
    }
}
