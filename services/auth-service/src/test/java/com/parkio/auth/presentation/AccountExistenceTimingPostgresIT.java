package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.when;

import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.PasswordResetLimiter;
import com.parkio.auth.application.RegistrationMailLimiter;
import com.parkio.auth.application.port.AccountExistsNoticeSender;
import com.parkio.auth.application.VerificationResendLimiter;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.application.port.RoleRepository;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.io.IOException;
import java.lang.management.ManagementFactory;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * CL-F14.2 measurement harness (owner decision B10a): login, forgot-password and
 * resend-verification must take the same time for an existing and an unknown account. For each
 * endpoint, 500 interleaved pairs (after 50 warm-up pairs) are timed through the whole HTTP stack
 * on PostgreSQL; the medians may differ by less than 5 ms. The e-mail provider is a stand-in that
 * takes 25 ms per message, like a real provider call, and every message must still be delivered.
 * Synthetic accounts only; the lockout tracker and the cooldown limiters are stubbed open so every
 * sample is comparable.
 *
 * <p>D-D1 / S5: registration is measured the same way for each path an existing address can take (verified,
 * unverified with a live link and the same password, unverified with another password (D-D3 amendment (b)),
 * inside the registration mail cooldown, being erased) against a new address.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
@AutoConfigureMockMvc
class AccountExistenceTimingPostgresIT {

    private static final String GATEWAY_SECRET = "test-only-parkio-gateway-internal-secret-0123456789";
    private static final int WARMUP = 50;
    private static final int SAMPLES = 500;
    private static final double MAX_MEDIAN_DIFFERENCE_MS = 5.0;
    private static final long PROVIDER_LATENCY_MS = 25;
    private static final String CORRECT_PASSWORD = "CorrectHorse-123";
    private static final String WRONG_PASSWORD = "WrongHorse-456";
    /** A policy-valid password other than the seeded one (D-D3 amendment (b) path). */
    private static final String OTHER_PASSWORD = "Testtest-testtest-1A";

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_timing_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    @DynamicPropertySource
    static void configure(DynamicPropertyRegistry registry) {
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
        registry.add("parkio.security.email-verification.log-token", () -> "false");
        registry.add("parkio.security.password-reset.log-token", () -> "false");
        // S5: registration mail goes out after the response, as in production (tests send it inline otherwise).
        registry.add("parkio.test.registration-mail-after-response", () -> "true");
    }

    @Autowired private MockMvc mockMvc;
    @Autowired private AuthUserRepository authUsers;
    @Autowired private RoleRepository roleRepository;
    @Autowired private RoleJpaRepository roleEntities;

    @MockitoBean private LoginFailureTracker loginFailures;
    @MockitoBean private VerificationResendLimiter verificationResendLimiter;
    @MockitoBean private PasswordResetLimiter passwordResetLimiter;
    @MockitoBean private EmailVerificationSender emailVerificationSender;
    @MockitoBean private PasswordResetEmailSender passwordResetEmailSender;
    @MockitoBean private AccountExistsNoticeSender accountExistsNoticeSender;
    @MockitoBean private RegistrationMailLimiter registrationMailLimiter;
    @Autowired private JdbcTemplate jdbc;

    private final AtomicInteger noticesDelivered = new AtomicInteger();

    private final AtomicInteger verificationsDelivered = new AtomicInteger();
    private final AtomicInteger resetsDelivered = new AtomicInteger();
    private final AtomicInteger finishLinksDelivered = new AtomicInteger();
    private final Random order = new Random(20261003L);

    @BeforeEach
    void stubCollaborators() {
        if (roleEntities.findByName(RoleName.USER).isEmpty()) {
            roleEntities.save(new RoleEntity(UUID.randomUUID(), RoleName.USER));
        }
        when(loginFailures.retryAfter(anyString(), anyString(), any())).thenReturn(java.time.Duration.ZERO);
        when(loginFailures.recordFailure(anyString(), anyString(), any()))
                .thenReturn(new LoginFailureTracker.LoginFailureOutcome(1, 1, java.time.Duration.ZERO, null));
        when(verificationResendLimiter.tryAcquire(anyString())).thenReturn(true);
        when(passwordResetLimiter.tryAcquire(anyString())).thenReturn(true);
        doAnswer(invocation -> {
            Thread.sleep(PROVIDER_LATENCY_MS);
            verificationsDelivered.incrementAndGet();
            return null;
        }).when(emailVerificationSender).sendVerificationLink(anyString(), anyString(), any(EmailLocale.class));
        doAnswer(invocation -> {
            Thread.sleep(PROVIDER_LATENCY_MS);
            resetsDelivered.incrementAndGet();
            return null;
        }).when(passwordResetEmailSender).sendResetLink(anyString(), anyString(), any(EmailLocale.class));
        doAnswer(invocation -> {
            Thread.sleep(PROVIDER_LATENCY_MS);
            finishLinksDelivered.incrementAndGet();
            return null;
        }).when(passwordResetEmailSender).sendFinishRegistrationLink(anyString(), anyString(), any(EmailLocale.class));
        doAnswer(invocation -> {
            Thread.sleep(PROVIDER_LATENCY_MS);
            noticesDelivered.incrementAndGet();
            return null;
        }).when(accountExistsNoticeSender).sendAccountExistsNotice(anyString(), any(EmailLocale.class));
        // Addresses seeded as "inside the cooldown" have had a registration mail within the period.
        when(registrationMailLimiter.tryAcquire(anyString()))
                .thenAnswer(invocation -> !invocation.<String>getArgument(0).contains("-cooldown-"));
    }

    /**
     * S5: a new address and each path of an existing one take the same time. One sample of every kind per round,
     * in random order; each kind's median is compared with the new address's.
     */
    @Test
    void registrationTakesTheSameTimeOnEveryPath() throws Exception {
        Map<String, List<String>> existing = new LinkedHashMap<>();
        existing.put("verified", seed("timing-reg-verified", true));
        existing.put("pending", seed("timing-reg-pending", false));
        // D-D3 amendment (b): another password clears the account and mails a choose-a-password link.
        existing.put("pending-other", seed("timing-reg-other", false));
        existing.put("cooldown", seed("timing-reg-cooldown-", true));
        List<String> erased = seed("timing-reg-erased", true);
        erased.forEach(email -> jdbc.update("UPDATE auth_users SET status = 'ERASURE_IN_PROGRESS' WHERE email = ?",
                email));
        existing.put("erasure", erased);
        verificationsDelivered.set(0);
        noticesDelivered.set(0);
        finishLinksDelivered.set(0);
        RequestFor register = email -> post("/api/v1/auth/register",
                "{\"email\":\"%s\",\"password\":\"%s\",\"locale\":\"en\"}".formatted(email,
                        email.contains("timing-reg-other-") ? OTHER_PASSWORD : CORRECT_PASSWORD));

        Map<String, Timings> timings = new LinkedHashMap<>();
        existing.keySet().forEach(kind -> timings.put(kind, new Timings()));
        List<String> kinds = new ArrayList<>(existing.keySet());
        kinds.add("new");
        for (int i = 0; i < WARMUP + SAMPLES; i++) {
            Collections.shuffle(kinds, order);
            Map<String, Long> round = new LinkedHashMap<>();
            for (String kind : kinds) {
                String email = kind.equals("new")
                        ? "timing-reg-new-" + UUID.randomUUID() + "@timing.parkio.test"
                        : existing.get(kind).get(i);
                round.put(kind, time(register, email));
            }
            if (i >= WARMUP) {
                for (String kind : existing.keySet()) {
                    timings.get(kind).existing.add(round.get(kind));
                    timings.get(kind).unknown.add(round.get("new"));
                }
            }
        }

        timings.forEach((kind, measured) -> measured.assertMediansWithinThreshold("register-" + kind));
        // Every new address and every unverified one got its link, every verified one its notice, after the
        // response; the cooldown and the erasure paths mailed nothing.
        awaitDeliveries(verificationsDelivered, 2 * (WARMUP + SAMPLES));
        awaitDeliveries(noticesDelivered, WARMUP + SAMPLES);
        awaitDeliveries(finishLinksDelivered, WARMUP + SAMPLES);
    }

    /**
     * Review of #994: a repeated probe of one address. An unverified account already left without a password
     * (registered again with another password before) answers in the time a verified account does, inside the
     * mail cooldown (nothing mailed on either side) and outside it (a notice against a fresh finish link).
     */
    @Test
    void anAddressAlreadyWithoutAPasswordTakesTheTimeOfAVerifiedOne() throws Exception {
        List<String> verifiedCooling = seed("timing-ver-cooldown", true);
        List<String> clearedCooling = seedWithoutPassword("timing-clr-cooldown");
        List<String> verified = seed("timing-ver", true);
        List<String> cleared = seedWithoutPassword("timing-clr");
        noticesDelivered.set(0);
        finishLinksDelivered.set(0);
        RequestFor register = email -> post("/api/v1/auth/register",
                "{\"email\":\"%s\",\"password\":\"%s\",\"locale\":\"en\"}".formatted(email, OTHER_PASSWORD));

        Timings inCooldown = pair(clearedCooling, verifiedCooling, register);
        Timings outside = pair(cleared, verified, register);

        inCooldown.assertMediansWithinThreshold("register-cleared-vs-verified-in-cooldown");
        outside.assertMediansWithinThreshold("register-cleared-vs-verified");
        awaitDeliveries(noticesDelivered, WARMUP + SAMPLES);
        awaitDeliveries(finishLinksDelivered, WARMUP + SAMPLES);
    }

    @Test
    void loginTakesTheSameTimeForAnUnknownAccountAsForAWrongPassword() throws Exception {
        List<String> existing = seed("timing-login", true);

        Timings timings = interleave(existing, email -> post("/api/v1/auth/login",
                "{\"email\":\"%s\",\"password\":\"%s\"}".formatted(email, WRONG_PASSWORD)));

        timings.assertMediansWithinThreshold("login");
    }

    @Test
    void forgotPasswordTakesTheSameTimeAndStillDeliversEveryResetLink() throws Exception {
        List<String> existing = seed("timing-forgot", true);
        resetsDelivered.set(0);

        Timings timings = interleave(existing, email -> post("/api/v1/auth/forgot-password",
                "{\"email\":\"%s\",\"locale\":\"en\"}".formatted(email)));

        timings.assertMediansWithinThreshold("forgot-password");
        awaitDeliveries(resetsDelivered, existing.size());
    }

    @Test
    void resendVerificationTakesTheSameTimeAndStillDeliversEveryLink() throws Exception {
        List<String> existing = seed("timing-resend", false);
        verificationsDelivered.set(0);

        Timings timings = interleave(existing, email -> post("/api/v1/auth/resend-verification",
                "{\"email\":\"%s\",\"locale\":\"en\"}".formatted(email)));

        timings.assertMediansWithinThreshold("resend-verification");
        awaitDeliveries(verificationsDelivered, existing.size());
    }

    /** One existing account per sample, so no sample sees state left by another. */
    private List<String> seed(String prefix, boolean verified) {
        String passwordHash = new BCryptPasswordEncoder().encode(CORRECT_PASSWORD);
        Role user = roleRepository.findByName(RoleName.USER).orElseThrow();
        Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
        List<String> emails = new ArrayList<>();
        for (int i = 0; i < WARMUP + SAMPLES; i++) {
            String email = (prefix + "-" + i + "-" + UUID.randomUUID() + "@timing.parkio.test").toLowerCase(Locale.ROOT);
            AuthUser account = AuthUser.register(email, passwordHash, "seed-" + UUID.randomUUID(),
                    now.plus(1, ChronoUnit.DAYS), now, EmailLocale.EN, Set.of(user), now);
            if (verified) {
                account.verifyEmail(now);
            }
            authUsers.save(account);
            emails.add(email);
        }
        return emails;
    }

    /** Unverified accounts as a registration with another password leaves them: no usable password, no link. */
    private List<String> seedWithoutPassword(String prefix) {
        List<String> emails = seed(prefix, false);
        emails.forEach(email -> jdbc.update("UPDATE auth_users SET password_hash = ?, "
                + "email_verification_token_hash = NULL, email_verification_expires_at = NULL WHERE email = ?",
                AuthUser.UNUSABLE_PASSWORD_HASH, email));
        return emails;
    }

    /** Pairs in a random order; the first list is reported as "existing", the second as "unknown". */
    private Timings pair(List<String> measured, List<String> baseline, RequestFor request) throws Exception {
        Timings timings = new Timings();
        for (int i = 0; i < measured.size(); i++) {
            boolean measuredFirst = order.nextBoolean();
            long first = time(request, measuredFirst ? measured.get(i) : baseline.get(i));
            long second = time(request, measuredFirst ? baseline.get(i) : measured.get(i));
            if (i >= WARMUP) {
                timings.existing.add(measuredFirst ? first : second);
                timings.unknown.add(measuredFirst ? second : first);
            }
        }
        return timings;
    }

    private Timings interleave(List<String> existing, RequestFor request) throws Exception {
        Timings timings = new Timings();
        for (int i = 0; i < existing.size(); i++) {
            String unknown = "timing-unknown-" + UUID.randomUUID() + "@timing.parkio.test";
            boolean existingFirst = order.nextBoolean();
            long first = time(request, existingFirst ? existing.get(i) : unknown);
            long second = time(request, existingFirst ? unknown : existing.get(i));
            if (i >= WARMUP) {
                timings.existing.add(existingFirst ? first : second);
                timings.unknown.add(existingFirst ? second : first);
            }
        }
        return timings;
    }

    private long time(RequestFor request, String email) throws Exception {
        long started = System.nanoTime();
        int status = mockMvc.perform(request.build(email)).andReturn().getResponse().getStatus();
        long elapsed = System.nanoTime() - started;
        assertThat(status).as("uniform status").isIn(200, 201, 202, 401);
        return elapsed;
    }

    private static MockHttpServletRequestBuilder post(String path, String body) {
        return MockMvcRequestBuilders.post(path)
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body);
    }

    private static void awaitDeliveries(AtomicInteger delivered, int expected) throws InterruptedException {
        long deadline = System.nanoTime() + 120_000_000_000L;
        while (delivered.get() < expected && System.nanoTime() < deadline) {
            Thread.sleep(50);
        }
        assertThat(delivered.get()).as("messages delivered").isEqualTo(expected);
    }

    @FunctionalInterface
    private interface RequestFor {
        MockHttpServletRequestBuilder build(String email);
    }

    private static final class Timings {
        private final List<Long> existing = new ArrayList<>();
        private final List<Long> unknown = new ArrayList<>();

        void assertMediansWithinThreshold(String endpoint) {
            double existingMedian = medianMs(existing);
            double unknownMedian = medianMs(unknown);
            double difference = existingMedian - unknownMedian;
            // The whole measurement goes into the assertion message: CI logs show a failed test's
            // message (FULL exception format for integrationTest), but not its standard output.
            String measurement = String.format(Locale.ROOT,
                    "TIMING endpoint=%s pairs=%d existingMedianMs=%.3f unknownMedianMs=%.3f diffMs=%.3f "
                            + "thresholdMs=%.1f existingP90Ms=%.3f unknownP90Ms=%.3f %s",
                    endpoint, existing.size(), existingMedian, unknownMedian, difference,
                    MAX_MEDIAN_DIFFERENCE_MS, percentileMs(existing, 0.9), percentileMs(unknown, 0.9),
                    runnerConditions());
            System.out.println(measurement);
            assertThat(existing).as("%s", measurement).hasSize(SAMPLES);
            assertThat(Math.abs(difference)).as("%s", measurement).isLessThan(MAX_MEDIAN_DIFFERENCE_MS);
        }

        /**
         * Load and CI identity when the measurement ends, so a failure in CI can be told apart from
         * a busy runner: Gradle runs the modules' integration tests in parallel. No secrets: only
         * the CPU count, /proc/loadavg and GitHub's run, job and runner names.
         */
        private static String runnerConditions() {
            String load;
            try {
                String[] fields = Files.readString(Path.of("/proc/loadavg")).trim().split("\\s+");
                load = "load1/5/15=" + fields[0] + "/" + fields[1] + "/" + fields[2] + " runnable=" + fields[3];
            } catch (IOException | RuntimeException unavailable) {
                load = String.format(Locale.ROOT, "load1=%.2f",
                        ManagementFactory.getOperatingSystemMXBean().getSystemLoadAverage());
            }
            return "cpus=" + Runtime.getRuntime().availableProcessors() + " " + load
                    + " ci=" + env("GITHUB_WORKFLOW") + "/" + env("GITHUB_JOB")
                    + " run=" + env("GITHUB_RUN_ID") + "/" + env("GITHUB_RUN_ATTEMPT")
                    + " runner=" + env("RUNNER_NAME") + " image=" + env("ImageOS") + "/" + env("ImageVersion");
        }

        private static String env(String name) {
            String value = System.getenv(name);
            return value == null || value.isBlank() ? "-" : value.trim().replaceAll("\\s+", "_");
        }

        private static double medianMs(List<Long> nanos) {
            return percentileMs(nanos, 0.5);
        }

        private static double percentileMs(List<Long> nanos, double quantile) {
            List<Long> sorted = new ArrayList<>(nanos);
            Collections.sort(sorted);
            int n = sorted.size();
            double position = quantile * (n - 1);
            int lower = (int) Math.floor(position);
            int upper = (int) Math.ceil(position);
            double value = sorted.get(lower) + (sorted.get(upper) - sorted.get(lower)) * (position - lower);
            return value / 1_000_000.0;
        }
    }
}
