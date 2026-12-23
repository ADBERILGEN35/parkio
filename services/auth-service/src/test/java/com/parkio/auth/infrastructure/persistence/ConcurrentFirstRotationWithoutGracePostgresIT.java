package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.command.LoginCommand;
import com.parkio.auth.application.command.LogoutCommand;
import com.parkio.auth.application.command.RefreshTokenCommand;
import com.parkio.auth.application.port.AccessTokenIssuer;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.application.port.RefreshTokenHasher;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.application.result.AuthResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import com.jayway.jsonpath.JsonPath;
import jakarta.servlet.http.Cookie;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/** Two first rotations of one refresh token at the same moment, with the grace window off. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
@AutoConfigureMockMvc
@ExtendWith(OutputCaptureExtension.class)
class ConcurrentFirstRotationWithoutGracePostgresIT {

    private static final String PASSWORD = "Testtest-testtest-1A";  // policy-valid, low-entropy test value
    private static final String GATEWAY_SECRET = "test-only-parkio-gateway-internal-secret-0123456789";
    private static final String ALLOWED_ORIGIN = "http://localhost:5173";
    private static final String REFRESH_COOKIE = "parkio_refresh";

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_first_rotation_off_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.kafka.listener.auto-startup", () -> "false");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
        registry.add("parkio.security.jwt.refresh-reuse-grace", () -> "PT0S");
    }

    @Autowired private AuthApplicationService auth;
    @Autowired private AuthUserRepository users;
    @Autowired private RefreshTokenRepository refreshTokens;
    @Autowired private RefreshTokenHasher hasher;
    @Autowired private RoleJpaRepository roles;
    @Autowired private MockMvc mockMvc;
    @Autowired private TransactionTemplate transactions;

    @MockitoBean private LoginFailureTracker loginFailures;
    @MockitoSpyBean private PasswordHasher passwordHasher;
    @MockitoSpyBean private AccessTokenIssuer accessTokenIssuer;

    private final ExecutorService threads = Executors.newFixedThreadPool(2);

    @AfterEach
    void stopThreads() {
        threads.shutdownNow();
    }

    /**
     * Without the window the second caller gets the plain refusal (the web cookie stays, see AuthController):
     * nothing of its attempt is stored, the first caller's successor is the family's one active token and
     * works, and nobody is signed out. No token hash is logged.
     */
    @Test
    void twoFirstRotationsAtOnceLeaveOneSuccessorAndRefuseTheOtherCaller(CapturedOutput output) throws Exception {
        AuthUser user = seed();
        String token = login(user);
        long epoch = auth.sessionEpoch(user.id());

        List<Object> outcomes = rotateTwiceAtOnce(token);

        assertThat(outcomes).filteredOn(o -> o instanceof AuthResult).hasSize(1);
        assertThat(outcomes).filteredOn(o -> o instanceof AuthException auth
                && auth.errorCode() == AuthErrorCode.INVALID_REFRESH_TOKEN).hasSize(1);
        String successor = outcomes.stream().filter(o -> o instanceof AuthResult)
                .map(o -> ((AuthResult) o).refreshToken()).findFirst().orElseThrow();
        assertThat(refreshTokens.countActiveForUser(user.id(), Instant.now())).isEqualTo(1);
        assertThat(refreshTokens.findByTokenHash(hasher.hash(token)).orElseThrow().isReusedDetected()).isFalse();
        assertThat(auth.sessionEpoch(user.id())).isEqualTo(epoch);
        assertThat(auth.refresh(new RefreshTokenCommand(successor)).refreshToken()).isNotEqualTo(successor);
        assertThat(output.getAll()).doesNotContain(hasher.hash(successor)).doesNotContain(hasher.hash(token));
    }

    /**
     * AU-6: two tabs refresh with one cookie at the same moment. The refused one may be answered last, when the
     * browser already holds the other's new cookie, so its answer leaves the refresh cookie alone.
     */
    @Test
    void theRefusedOneOfTwoRefreshesAtOnceLeavesTheBrowsersCookieAlone() throws Exception {
        AuthUser user = seed();
        String token = login(user);
        MockHttpServletRequestBuilder firstTab = cookieRefresh(token);
        MockHttpServletRequestBuilder secondTab = cookieRefresh(token);
        Gate issuing = new Gate();
        doAnswer(invocation -> {
            issuing.pass();
            return invocation.callRealMethod();
        }).when(accessTokenIssuer).issue(any(), any());

        Future<MockHttpServletResponse> first = threads.submit(() -> answerTo(firstTab));
        assertThat(issuing.reached.await(20, TimeUnit.SECONDS)).isTrue();
        Future<MockHttpServletResponse> second = threads.submit(() -> answerTo(secondTab));
        waitUntilQueued(second);
        issuing.open.countDown();

        assertThat(first.get(20, TimeUnit.SECONDS).getStatus()).isEqualTo(200);
        MockHttpServletResponse refused = second.get(20, TimeUnit.SECONDS);
        assertThat(refused.getStatus()).isEqualTo(401);
        assertThat(refused.getContentAsString()).contains("INVALID_REFRESH_TOKEN");
        assertThat(refused.getHeaders(HttpHeaders.SET_COOKIE)).noneMatch(c -> c.startsWith(REFRESH_COOKIE));
        assertThat(refreshTokens.countActiveForUser(user.id(), Instant.now())).isEqualTo(1);
    }

    /** A refresh that a sign-out overtakes holds a cookie of a session that is over: that cookie goes. */
    @Test
    void aRefreshOvertakenByASignOutDropsItsCookie() throws Exception {
        AuthUser user = seed();
        String token = login(user);
        MockHttpServletRequestBuilder tab = cookieRefresh(token);

        Future<MockHttpServletResponse> refresh = transactions.execute(status -> {
            auth.logout(new LogoutCommand(token));
            Future<MockHttpServletResponse> started = threads.submit(() -> answerTo(tab));
            waitUntilQueued(started);
            return started;
        });

        MockHttpServletResponse refused = refresh.get(20, TimeUnit.SECONDS);
        assertThat(refused.getStatus()).isEqualTo(401);
        assertThat(refused.getHeaders(HttpHeaders.SET_COOKIE))
                .anyMatch(c -> c.startsWith(REFRESH_COOKIE + "=;") && c.contains("Max-Age=0"));
        assertThat(refreshTokens.countActiveForUser(user.id(), Instant.now())).isZero();
    }

    /** It waits for the account lock the test holds; one that has already answered is judged by its answer. */
    private static void waitUntilQueued(Future<?> request) {
        try {
            request.get(1500, TimeUnit.MILLISECONDS);
        } catch (TimeoutException queued) {
            // Expected.
        } catch (InterruptedException | ExecutionException failed) {
            throw new AssertionError(failed);
        }
    }

    private MockHttpServletResponse answerTo(MockHttpServletRequestBuilder request) throws Exception {
        return mockMvc.perform(request).andReturn().getResponse();
    }

    /**
     * Two first rotations of one token: the first is parked after it revoked the token, holding the account
     * lock; the second reads the token (still active for it) and queues on that lock. Then the first commits.
     */
    private List<Object> rotateTwiceAtOnce(String token) throws Exception {
        Gate issuing = new Gate();
        doAnswer(invocation -> {
            issuing.pass();
            return invocation.callRealMethod();
        }).when(accessTokenIssuer).issue(any(), any());
        Future<AuthResult> first = threads.submit(() -> auth.refresh(new RefreshTokenCommand(token)));
        assertThat(issuing.reached.await(20, TimeUnit.SECONDS)).isTrue();
        Future<AuthResult> second = threads.submit(() -> auth.refresh(new RefreshTokenCommand(token)));
        try {
            second.get(1500, TimeUnit.MILLISECONDS);
        } catch (TimeoutException queued) {
            // Expected: it waits for the first one's account lock.
        } catch (ExecutionException refused) {
            // Checked by the caller.
        }
        issuing.open.countDown();
        return new ArrayList<>(List.of(outcome(first), outcome(second)));
    }

    /** A browser's refresh with this cookie. */
    private MockHttpServletRequestBuilder cookieRefresh(String token) throws Exception {
        MockHttpServletResponse csrf = answerTo(get("/api/v1/auth/csrf")
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("Origin", ALLOWED_ORIGIN));
        return post("/api/v1/auth/refresh-token")
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("Origin", ALLOWED_ORIGIN)
                .header("X-XSRF-TOKEN", JsonPath.<String>read(csrf.getContentAsString(), "$.token"))
                .cookie(new Cookie(REFRESH_COOKIE, token), csrf.getCookie("XSRF-TOKEN"));
    }

    private String login(AuthUser user) {
        return auth.login(new LoginCommand(user.email(), PASSWORD, null)).refreshToken();
    }

    private AuthUser seed() {
        Role role = roles.findByName(RoleName.USER).map(entity -> new Role(entity.getId(), entity.getName()))
                .orElseThrow();
        return users.save(new AuthUser(UUID.randomUUID(), "race-" + UUID.randomUUID() + "@example.test",
                passwordHasher.hash(PASSWORD), AuthUserStatus.ACTIVE, null, Set.of(role), Instant.now(), null));
    }

    private static Object outcome(Future<AuthResult> task) throws Exception {
        try {
            return task.get(20, TimeUnit.SECONDS);
        } catch (ExecutionException failed) {
            return failed.getCause();
        }
    }

    /** Parks the first thread that reaches it until the test opens it; later callers pass straight through. */
    private static final class Gate {
        private final AtomicBoolean armed = new AtomicBoolean(true);
        private final CountDownLatch reached = new CountDownLatch(1);
        private final CountDownLatch open = new CountDownLatch(1);

        void pass() throws InterruptedException {
            if (armed.compareAndSet(true, false)) {
                reached.countDown();
                open.await(30, TimeUnit.SECONDS);
            }
        }
    }
}
