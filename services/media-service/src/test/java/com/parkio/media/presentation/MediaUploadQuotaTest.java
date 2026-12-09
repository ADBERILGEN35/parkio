package com.parkio.media.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.testsupport.TestImages;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder;

/** The daily upload limit of one account, over HTTP, with a limit of two. */
@SpringBootTest(properties = "parkio.media.upload.daily-limit=2")
@AutoConfigureMockMvc
class MediaUploadQuotaTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    private static final int RED = 0xC02020;
    private static final int GREEN = 0x20C020;
    private static final int BLUE = 0x2020C0;

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    @MockitoBean
    private MediaStoragePort storage;

    @BeforeEach
    void setUp() {
        when(storage.store(anyString(), any(byte[].class), anyString()))
                .thenAnswer(call -> new MediaStoragePort.StoredObject("test-bucket", call.getArgument(0)));
    }

    @Test
    void theUploadPastTheDailyLimitAnswers429AndStoresNothing() throws Exception {
        UUID owner = UUID.randomUUID();
        mockMvc.perform(upload(owner, RED)).andExpect(status().isCreated());
        mockMvc.perform(upload(owner, GREEN)).andExpect(status().isCreated());

        String retryAfter = mockMvc.perform(upload(owner, BLUE))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("MEDIA_QUOTA_EXCEEDED"))
                .andReturn().getResponse().getHeader("Retry-After");

        // A place comes free when the first of the two uploads, made a moment ago, is a day old.
        assertThat(retryAfter).isNotNull();
        assertThat(Long.parseLong(retryAfter)).isBetween(86_400L - 120, 86_400L);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_files WHERE owner_user_id = ?", Long.class, owner)).isEqualTo(2);
        verify(storage, times(2)).store(anyString(), any(byte[].class), anyString());
    }

    @Test
    void aPhotoTheAccountAlreadyHasIsAnsweredAtTheLimitAndDoesNotCount() throws Exception {
        UUID owner = UUID.randomUUID();
        String first = JsonPath.read(mockMvc.perform(upload(owner, RED)).andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(), "$.mediaId");
        mockMvc.perform(upload(owner, RED)).andExpect(status().isOk());
        mockMvc.perform(upload(owner, GREEN)).andExpect(status().isCreated());

        mockMvc.perform(upload(owner, RED))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.mediaId").value(first));
        mockMvc.perform(upload(owner, BLUE)).andExpect(status().isTooManyRequests());
    }

    @Test
    void oneAccountAtItsLimitDoesNotHoldBackAnother() throws Exception {
        UUID busy = UUID.randomUUID();
        mockMvc.perform(upload(busy, RED)).andExpect(status().isCreated());
        mockMvc.perform(upload(busy, GREEN)).andExpect(status().isCreated());
        mockMvc.perform(upload(busy, BLUE)).andExpect(status().isTooManyRequests());

        mockMvc.perform(upload(UUID.randomUUID(), BLUE)).andExpect(status().isCreated());
    }

    private static MockMultipartHttpServletRequestBuilder upload(UUID owner, int colour) {
        MockMultipartFile file = new MockMultipartFile(
                "file", "spot.jpg", "image/jpeg", TestImages.jpeg(16, 16, colour));
        return multipart("/api/v1/media/upload")
                .file(file)
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("X-User-Id", owner)
                .header("Idempotency-Key", UUID.randomUUID().toString());
    }
}
