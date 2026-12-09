package com.parkio.media.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.parkio.media.application.port.MediaScanner;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.testsupport.TestImages;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * Uploads in flight are bounded. With a pool of four connections one upload runs at a time, so
 * uploads stuck in the malware scan cannot take every connection, and the ones that get no turn
 * in time are told to retry.
 */
@SpringBootTest(properties = {
        "spring.datasource.hikari.maximum-pool-size=4",
        "spring.datasource.hikari.connection-timeout=1000",
        "parkio.media.upload.max-wait=300ms"})
@AutoConfigureMockMvc
class MediaUploadCapacityTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    private static final int UPLOADS = 4;

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private MediaStoragePort storage;

    @MockitoBean
    private MediaScanner scanner;

    @Test
    void uploadsBeyondCapacityAreAnsweredBusyAndLeaveDatabaseConnectionsForOtherRequests() throws Exception {
        CountDownLatch everyUploadScanning = new CountDownLatch(UPLOADS);
        CountDownLatch scanFinished = new CountDownLatch(1);
        when(scanner.scan(any(byte[].class))).thenAnswer(call -> {
            everyUploadScanning.countDown();
            scanFinished.await();
            return MediaScanner.ScanReport.ofClean();
        });
        when(storage.store(anyString(), any(byte[].class), anyString()))
                .thenAnswer(call -> new MediaStoragePort.StoredObject("test-bucket", call.getArgument(0)));

        ExecutorService clients = Executors.newFixedThreadPool(UPLOADS);
        try {
            List<Future<MockHttpServletResponse>> uploads = new ArrayList<>();
            for (int i = 0; i < UPLOADS; i++) {
                byte[] photo = TestImages.jpeg(16, 16, 60 + i);
                uploads.add(clients.submit(() -> mockMvc.perform(upload(photo)).andReturn().getResponse()));
            }
            // Unbounded, all four reach the scan holding a connection each; bounded, this times out.
            everyUploadScanning.await(1500, TimeUnit.MILLISECONDS);

            mockMvc.perform(get("/internal/media/" + UUID.randomUUID() + "/status")
                            .header("X-Gateway-Auth", GATEWAY_SECRET))
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.code").value("MEDIA_NOT_FOUND"));

            scanFinished.countDown();
            List<MockHttpServletResponse> answers = new ArrayList<>();
            for (Future<MockHttpServletResponse> upload : uploads) {
                answers.add(upload.get(10, TimeUnit.SECONDS));
            }
            assertThat(answers).filteredOn(answer -> answer.getStatus() == 201).hasSize(1);
            assertThat(answers).filteredOn(answer -> answer.getStatus() == 503).hasSize(UPLOADS - 1)
                    .allSatisfy(busy -> {
                        assertThat(busy.getHeader("Retry-After")).isEqualTo("5");
                        assertThat(JsonPath.<String>read(busy.getContentAsString(), "$.code"))
                                .isEqualTo("SERVICE_UNAVAILABLE");
                    });
        } finally {
            scanFinished.countDown();
            clients.shutdownNow();
        }
    }

    private static org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder upload(
            byte[] photo) {
        return multipart("/api/v1/media/upload")
                .file(new MockMultipartFile("file", "spot.jpg", "image/jpeg", photo))
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("X-User-Id", UUID.randomUUID().toString())
                .header("Idempotency-Key", UUID.randomUUID().toString());
    }
}
