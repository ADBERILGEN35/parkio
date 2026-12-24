package com.parkio.media.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;

import com.jayway.jsonpath.JsonPath;
import com.parkio.media.application.port.MediaScanner;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.testsupport.TestImages;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.assertj.core.api.SoftAssertions;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * One account cannot take the upload slots from everybody else: it has one upload at a time, and a
 * limited number of attempts an hour, whatever becomes of them. Two uploads run at once here.
 */
@SpringBootTest(properties = {
        "spring.datasource.hikari.maximum-pool-size=8",
        "parkio.media.upload.max-concurrent=2",
        "parkio.media.upload.max-wait=20s",
        "parkio.media.upload.hourly-attempts=3"})
@AutoConfigureMockMvc
class MediaUploadPerAccountTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    /** Well below the wait for a slot: an answer within it did not wait for one. */
    private static final Duration AT_ONCE = Duration.ofSeconds(5);
    private static final byte[] PHOTO = TestImages.jpeg(16, 16, 11);
    private static final byte[] OTHER_PHOTO = TestImages.jpeg(16, 16, 73);
    private static final byte[] SLOW_PHOTO = TestImages.jpeg(16, 16, 140);
    private static final byte[] SECOND_SLOW_PHOTO = TestImages.jpeg(16, 16, 201);

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private MeterRegistry meters;

    @MockitoBean
    private MediaStoragePort storage;

    @MockitoBean
    private MediaScanner scanner;

    private final ExecutorService clients = Executors.newCachedThreadPool();
    private final CountDownLatch slowScansFinish = new CountDownLatch(1);
    private final CountDownLatch slowScanRuns = new CountDownLatch(1);
    private final CountDownLatch secondSlowScanRuns = new CountDownLatch(1);

    @BeforeEach
    void setUp() {
        reset(storage, scanner);
        when(storage.store(anyString(), any(byte[].class), anyString()))
                .thenAnswer(call -> new MediaStoragePort.StoredObject("test-bucket", call.getArgument(0)));
        when(scanner.scan(any(byte[].class))).thenAnswer(call -> {
            byte[] photo = call.getArgument(0);
            boolean second = Arrays.equals(photo, SECOND_SLOW_PHOTO);
            if (second || Arrays.equals(photo, SLOW_PHOTO)) {
                (second ? secondSlowScanRuns : slowScanRuns).countDown();
                slowScansFinish.await();
            }
            return MediaScanner.ScanReport.ofClean();
        });
    }

    @AfterEach
    void releaseEveryUpload() {
        slowScansFinish.countDown();
        clients.shutdownNow();
    }

    @Test
    void aSecondUploadOfAnAccountIsRefusedAtOnceAndAnotherAccountGetsTheOtherSlot() throws Exception {
        UUID account = UUID.randomUUID();
        double parallel = limited("parallel");
        double busy = meters.counter("parkio.media.busy.count").count();
        double rejected = meters.counter("parkio.media.rejected.count").count();
        Future<MockHttpServletResponse> first = send(account, SLOW_PHOTO);
        assertThat(slowScanRuns.await(10, TimeUnit.SECONDS)).as("the account's first upload runs").isTrue();

        MockHttpServletResponse second = answeredAtOnce(send(account, SECOND_SLOW_PHOTO));
        MockHttpServletResponse anotherAccounts = answeredAtOnce(send(UUID.randomUUID(), PHOTO));

        SoftAssertions softly = new SoftAssertions();
        softly.assertThat(second).as("answer to the account's second upload, at once").isNotNull();
        softly.assertThat(anotherAccounts).as("answer to another account's upload, at once").isNotNull();
        softly.assertAll();
        assertThat(second.getStatus()).isEqualTo(503);
        assertThat(second.getHeader("Retry-After")).isEqualTo("5");
        assertThat(code(second)).isEqualTo("SERVICE_UNAVAILABLE");
        assertThat(anotherAccounts.getStatus()).isEqualTo(201);

        assertThat(limited("parallel") - parallel).as("counted as held back by its own account").isEqualTo(1);
        assertThat(meters.counter("parkio.media.busy.count").count()).as("a slot was free").isEqualTo(busy);
        assertThat(meters.counter("parkio.media.rejected.count").count()).as("nobody looked at the photo")
                .isEqualTo(rejected);

        slowScansFinish.countDown();
        assertThat(first.get(10, TimeUnit.SECONDS).getStatus()).isEqualTo(201);
        assertThat(answer(account, OTHER_PHOTO, UUID.randomUUID()).getStatus())
                .as("the next upload, once the first has ended").isEqualTo(201);
    }

    @Test
    void aRefusedARepeatedAndANewPhotoAllCountTowardsTheHourlyAttempts() throws Exception {
        UUID account = UUID.randomUUID();
        double hourly = limited("hourly");
        double rejected = meters.counter("parkio.media.rejected.count").count();
        assertThat(answer(account, PHOTO, UUID.randomUUID()).getStatus()).isEqualTo(201);
        assertThat(answer(account, PHOTO, UUID.randomUUID()).getStatus()).as("the same photo again").isEqualTo(200);
        assertThat(answer(account, Arrays.copyOf(PHOTO, 40), UUID.randomUUID()).getStatus())
                .as("a photo that cannot be decoded").isEqualTo(422);

        MockHttpServletResponse refused = answer(account, OTHER_PHOTO, UUID.randomUUID());

        assertThat(refused.getStatus()).isEqualTo(429);
        assertThat(code(refused)).isEqualTo("RATE_LIMITED");
        // The first of the three attempts, made a moment ago, leaves the hour first.
        assertThat(Long.parseLong(refused.getHeader("Retry-After"))).isBetween(3_600L - 60, 3_600L);
        verify(scanner, times(3)).scan(any(byte[].class));
        assertThat(limited("hourly") - hourly).isEqualTo(1);
        assertThat(meters.counter("parkio.media.rejected.count").count() - rejected)
                .as("only the photo that cannot be decoded is a rejection").isEqualTo(1);
        assertThat(answer(UUID.randomUUID(), OTHER_PHOTO, UUID.randomUUID()).getStatus())
                .as("another account").isEqualTo(201);
    }

    @Test
    void aRepeatWithTheSameKeyCountsToo() throws Exception {
        UUID account = UUID.randomUUID();
        UUID key = UUID.randomUUID();
        for (int i = 0; i < 3; i++) {
            assertThat(answer(account, PHOTO, key).getStatus()).isEqualTo(201);
        }

        assertThat(answer(account, PHOTO, key).getStatus()).isEqualTo(429);
    }

    @Test
    void anAccountErasedWhileItsUploadWaitsIsRefusedAndLeavesNoPlaceTaken() throws Exception {
        UUID account = UUID.randomUUID();
        List<Future<MockHttpServletResponse>> slow = List.of(
                send(UUID.randomUUID(), SLOW_PHOTO), send(UUID.randomUUID(), SECOND_SLOW_PHOTO));
        assertThat(slowScanRuns.await(10, TimeUnit.SECONDS)
                && secondSlowScanRuns.await(10, TimeUnit.SECONDS)).as("both slots are taken").isTrue();
        CompletableFuture<MockHttpServletResponse> answered = new CompletableFuture<>();
        Thread waiting = Thread.ofPlatform().start(() -> {
            try {
                answered.complete(answer(account, PHOTO, UUID.randomUUID()));
            } catch (Exception failure) {
                answered.completeExceptionally(failure);
            }
        });
        while (waiting.getState() != Thread.State.TIMED_WAITING && !answered.isDone()) {
            Thread.sleep(10);
        }

        jdbc.update("INSERT INTO erased_user_tombstones (auth_user_id, erased_at) VALUES (?, CURRENT_TIMESTAMP)",
                account);
        slowScansFinish.countDown();

        for (MockHttpServletResponse answer : List.of(answered.get(10, TimeUnit.SECONDS),
                answer(account, PHOTO, UUID.randomUUID()))) {
            assertThat(answer.getStatus()).isEqualTo(403);
            assertThat(code(answer)).isEqualTo("ACCOUNT_ERASED");
        }
        for (Future<MockHttpServletResponse> upload : slow) {
            assertThat(upload.get(10, TimeUnit.SECONDS).getStatus()).isEqualTo(201);
        }
        verify(storage, times(2)).store(anyString(), any(byte[].class), anyString());
    }

    private Future<MockHttpServletResponse> send(UUID account, byte[] photo) {
        return clients.submit(() -> answer(account, photo, UUID.randomUUID()));
    }

    /** The upload's answer, or null if it is still waiting for a slot or being processed. */
    private static MockHttpServletResponse answeredAtOnce(Future<MockHttpServletResponse> upload) throws Exception {
        try {
            return upload.get(AT_ONCE.toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException stillRunning) {
            return null;
        }
    }

    private MockHttpServletResponse answer(UUID account, byte[] photo, UUID key) throws Exception {
        return mockMvc.perform(multipart("/api/v1/media/upload")
                        .file(new MockMultipartFile("file", "spot.jpg", "image/jpeg", photo))
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("X-User-Id", account)
                        .header("Idempotency-Key", key))
                .andReturn().getResponse();
    }

    private static String code(MockHttpServletResponse answer) throws Exception {
        return JsonPath.read(answer.getContentAsString(), "$.code");
    }

    /** Uploads held back because of their own account's other uploads; nothing before the first one. */
    private double limited(String limit) {
        Counter counter = meters.find("parkio.media.limited.count").tag("limit", limit).counter();
        return counter == null ? 0 : counter.count();
    }
}
