package com.parkio.media.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.testsupport.TestImages;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder;

/**
 * A progressive JPEG that is intact, but whose decoding would take more memory or passes than an
 * upload is given, is refused with a code of its own: the apps can then say what to do about it,
 * which they cannot for a photo that is merely unreadable. The refusals are counted.
 */
@SpringBootTest
@AutoConfigureMockMvc
class MediaProgressiveJpegUploadTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    private static final String COUNTER = "parkio.media.rejected.progressive.count";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private MeterRegistry meterRegistry;

    @MockitoBean
    private MediaStoragePort storage;

    /** 4800x3600: the decoder would hold 49 MiB of coefficients for it outside the heap. */
    @Test
    void aProgressivePhotoBeyondTheDecoderBudgetAnswers422WithItsOwnCodeAndIsCounted() throws Exception {
        UUID owner = UUID.randomUUID();
        double before = refusals();

        mockMvc.perform(upload(owner, TestImages.progressivePhotoJpeg(4800, 3600)))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("PROGRESSIVE_IMAGE_TOO_LARGE"));

        assertThat(refusals()).isEqualTo(before + 1);
        verifyNoInteractions(storage);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_files WHERE owner_user_id = ?", Long.class, owner)).isZero();
    }

    @Test
    void aJpegInMoreScansThanTheDecoderDrawsAnswersTheSame() throws Exception {
        byte[] fiftyScans = TestImages.withRepeatedScan(TestImages.progressivePhotoJpeg(64, 48), 40);
        double before = refusals();

        mockMvc.perform(upload(UUID.randomUUID(), fiftyScans))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("PROGRESSIVE_IMAGE_TOO_LARGE"));

        assertThat(refusals()).isEqualTo(before + 1);
    }

    /** An unreadable photo keeps its own answer and is not counted here. */
    @Test
    void aPhotoThatCannotBeDecodedIsStillAnInvalidImage() throws Exception {
        byte[] truncated = new byte[] {(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 1, 2, 3, 4, 5};
        double before = refusals();

        mockMvc.perform(upload(UUID.randomUUID(), truncated))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INVALID_IMAGE"));

        assertThat(refusals()).isEqualTo(before);
    }

    private double refusals() {
        Counter counter = meterRegistry.find(COUNTER).counter();
        return counter == null ? 0.0 : counter.count();
    }

    private static MockMultipartHttpServletRequestBuilder upload(UUID owner, byte[] photo) {
        MockMultipartFile file = new MockMultipartFile("file", "spot.jpg", "image/jpeg", photo);
        return multipart("/api/v1/media/upload")
                .file(file)
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("X-User-Id", owner)
                .header("Idempotency-Key", UUID.randomUUID().toString());
    }
}
