package com.parkio.media.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.infrastructure.storage.MediaStorageException;
import com.parkio.media.testsupport.TestImages;
import java.io.IOException;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.AbstractMockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder;

/**
 * Statuses of failures that are not about the uploaded photo: a storage outage is retryable (503
 * with {@code Retry-After}), and a request the service cannot read, route or accept answers 400,
 * 404, 405 or 415. None of them is a 500.
 */
@SpringBootTest
@AutoConfigureMockMvc
class MediaErrorStatusTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    @MockitoBean
    private MediaStoragePort storage;

    @BeforeEach
    void setUp() {
        jdbc.update("DELETE FROM idempotency_records");
        jdbc.update("DELETE FROM media_validation_results");
        jdbc.update("DELETE FROM outbox_events");
        jdbc.update("DELETE FROM media_files");
        reset(storage);
    }

    @Test
    void anUploadTheStoreRefusedAnswers503AndMayBeRetried() throws Exception {
        when(storage.store(anyString(), any(byte[].class), anyString()))
                .thenThrow(new MediaStoragePort.WriteNotAppliedException(
                        "nothing was stored", new IOException("connection refused")));

        mockMvc.perform(upload(UUID.randomUUID()))
                .andExpect(status().isServiceUnavailable())
                .andExpect(header().string("Retry-After", "5"))
                .andExpect(jsonPath("$.code").value("SERVICE_UNAVAILABLE"));

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM media_files", Long.class)).isZero();
    }

    @Test
    void anUploadWhoseStorageWriteFailedAnswers503() throws Exception {
        when(storage.store(anyString(), any(byte[].class), anyString()))
                .thenThrow(new MediaStorageException("outcome unknown", new IOException("timeout")));

        mockMvc.perform(upload(UUID.randomUUID()))
                .andExpect(status().isServiceUnavailable())
                .andExpect(header().string("Retry-After", "5"))
                .andExpect(jsonPath("$.code").value("SERVICE_UNAVAILABLE"));
    }

    @Test
    void aPhotoUrlWhileTheStoreIsDownAnswers503() throws Exception {
        UUID owner = UUID.randomUUID();
        when(storage.store(anyString(), any(byte[].class), anyString()))
                .thenAnswer(call -> new MediaStoragePort.StoredObject("test-bucket", call.getArgument(0)));
        MvcResult uploaded = mockMvc.perform(upload(owner)).andExpect(status().isCreated()).andReturn();
        String mediaId = com.jayway.jsonpath.JsonPath.read(
                uploaded.getResponse().getContentAsString(), "$.mediaId");
        when(storage.generatePresignedGetUrl(anyString(), any(Instant.class), any(Duration.class)))
                .thenThrow(new MediaStorageException("cannot presign", new IOException("unreachable")));

        mockMvc.perform(authed(get("/api/v1/media/" + mediaId + "/access-url"), owner))
                .andExpect(status().isServiceUnavailable())
                .andExpect(header().string("Retry-After", "5"))
                .andExpect(jsonPath("$.code").value("SERVICE_UNAVAILABLE"));
    }

    @Test
    void aMediaIdThatIsNotAUuidAnswers400() throws Exception {
        mockMvc.perform(authed(get("/api/v1/media/not-a-uuid"), UUID.randomUUID()))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void anUploadThatIsNotMultipartAnswers400() throws Exception {
        mockMvc.perform(authed(post("/api/v1/media/upload"), UUID.randomUUID())
                        .header("Idempotency-Key", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void aBodyThatIsNotJsonAnswers415() throws Exception {
        mockMvc.perform(authed(patch("/api/v1/media/" + UUID.randomUUID() + "/claimed-region"), UUID.randomUUID())
                        .contentType(MediaType.TEXT_PLAIN)
                        .content("the left half"))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void anUnknownPathAnswers404() throws Exception {
        mockMvc.perform(authed(get("/api/v1/media/a/b/c"), UUID.randomUUID()))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
    }

    @Test
    void aMethodThePathDoesNotTakeAnswers405() throws Exception {
        mockMvc.perform(authed(put("/api/v1/media/upload"), UUID.randomUUID()))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(jsonPath("$.code").value("METHOD_NOT_ALLOWED"));
    }

    private static MockMultipartHttpServletRequestBuilder upload(UUID owner) {
        MockMultipartFile file = new MockMultipartFile("file", "spot.jpg", "image/jpeg", TestImages.jpeg());
        return authed(multipart("/api/v1/media/upload").file(file), owner)
                .header("Idempotency-Key", UUID.randomUUID().toString());
    }

    private static <B extends AbstractMockHttpServletRequestBuilder<B>> B authed(B request, UUID user) {
        return request.header("X-Gateway-Auth", GATEWAY_SECRET).header("X-User-Id", user);
    }
}
