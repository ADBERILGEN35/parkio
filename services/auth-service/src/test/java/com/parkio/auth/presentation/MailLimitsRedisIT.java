package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.auth.application.port.AccountExistsNoticeSender;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.config.AuthRecoveryDispatchConfig;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.convention.TestBean;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * How many mails go out to one address in a day and to all addresses in an hour, and how many registrations one
 * client may send, over HTTP and with a real Redis. Above a mail limit every answer stays what it was, so nobody
 * learns from it whether the address has an account.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest(properties = {
        "parkio.auth.mail.daily-limit-per-address=5",
        "parkio.auth.mail.hourly-limit=8",
        "parkio.auth.registration.client-hourly-limit=6",
        // No waiting times, so that only the limits hold a mail back.
        "parkio.auth.registration.notice-cooldown=PT0S",
        "parkio.security.password-reset.request-cooldown=PT0S",
        "parkio.security.email-verification.resend-cooldown=PT0S"})
@AutoConfigureMockMvc
class MailLimitsRedisIT {

    private static final String GATEWAY_SECRET = "test-only-parkio-gateway-internal-secret-0123456789";
    private static final String PASSWORD = "Testtest-testtest-1A";  // policy-valid, low-entropy test value
    private static final String OTHER_PASSWORD = "Testtest-testtest-2B";  // policy-valid, low-entropy test value

    @Container
    static final GenericContainer<?> REDIS = new GenericContainer<>(DockerImageName.parse("redis:7-alpine"))
            .withExposedPorts(6379);

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private RoleJpaRepository roles;

    @Autowired
    private StringRedisTemplate redis;

    @MockitoBean
    private EmailVerificationSender verificationSender;

    @MockitoBean
    private PasswordResetEmailSender resetSender;

    @MockitoBean
    private AccountExistsNoticeSender noticeSender;

    /** The work after the answer runs at once, so a test sees every mail when the answer is there. */
    @TestBean(name = AuthRecoveryDispatchConfig.EXECUTOR, methodName = "atOnce")
    private ThreadPoolTaskExecutor afterTheAnswer;

    private record Mail(String address, String token) {
    }

    private final List<Mail> mails = new ArrayList<>();

    static ThreadPoolTaskExecutor atOnce() {
        return new ThreadPoolTaskExecutor() {
            @Override
            public void execute(Runnable task) {
                task.run();
            }
        };
    }

    @DynamicPropertySource
    static void redis(DynamicPropertyRegistry registry) {
        registry.add("spring.data.redis.host", REDIS::getHost);
        registry.add("spring.data.redis.port", () -> REDIS.getMappedPort(6379));
    }

    @BeforeEach
    void setUp() {
        redis.getConnectionFactory().getConnection().serverCommands().flushAll();
        if (roles.findByName(RoleName.USER).isEmpty()) {
            roles.save(new RoleEntity(UUID.randomUUID(), RoleName.USER));
        }
        Answer<Void> link = call -> {
            mails.add(new Mail(call.getArgument(0), call.getArgument(1)));
            return null;
        };
        doAnswer(link).when(verificationSender).sendVerificationLink(anyString(), anyString(), any(EmailLocale.class));
        doAnswer(link).when(resetSender).sendResetLink(anyString(), anyString(), any(EmailLocale.class));
        doAnswer(link).when(resetSender).sendFinishRegistrationLink(anyString(), anyString(), any(EmailLocale.class));
        doAnswer(call -> {
            mails.add(new Mail(call.getArgument(0), null));
            return null;
        }).when(noticeSender).sendAccountExistsNotice(anyString(), any(EmailLocale.class));
    }

    @Test
    void anAddressGetsFiveMailsOfAnyKindInADayAndItsLastLinkStaysValid() throws Exception {
        String email = newAddress();
        String client = "198.51.100.7";
        register(email, PASSWORD, client).andExpect(status().isCreated());
        ask("resend-verification", email).andExpect(status().isAccepted());
        ask("forgot-password", email).andExpect(status().isOk());
        register(email, OTHER_PASSWORD, client).andExpect(status().isCreated());
        ask("forgot-password", email).andExpect(status().isOk());
        assertThat(mailsTo(email)).hasSize(5);
        String lastLink = mailsTo(email).getLast().token();

        ask("forgot-password", email).andExpect(status().isOk());
        ask("resend-verification", email).andExpect(status().isAccepted());
        register(email, OTHER_PASSWORD, client).andExpect(status().isCreated());

        assertThat(mailsTo(email)).as("mails to one address in a day").hasSize(5);
        checkResetLink(lastLink).andExpect(status().isNoContent());
        String someoneElse = newAddress();
        register(someoneElse, PASSWORD, client).andExpect(status().isCreated());
        assertThat(mailsTo(someoneElse)).hasSize(1);
    }

    @Test
    void aboveTheHourlyLimitNobodyIsMailedAndEveryAnswerStaysTheSame() throws Exception {
        String known = newAddress();
        register(known, PASSWORD, "203.0.113.1").andExpect(status().isCreated());
        for (int i = 2; i <= 8; i++) {
            register(newAddress(), PASSWORD, "203.0.113." + i).andExpect(status().isCreated());
        }
        assertThat(mails).hasSize(8);

        String late = newAddress();
        register(late, PASSWORD, "203.0.113.9").andExpect(status().isCreated());
        for (String email : List.of(known, late, newAddress())) {
            ask("forgot-password", email).andExpect(status().isOk());
            ask("resend-verification", email).andExpect(status().isAccepted());
        }

        assertThat(mails).as("mails to all addresses in an hour").hasSize(8);
        verifyEmail(mailsTo(known).getFirst().token()).andExpect(status().isOk());
    }

    @Test
    void aClientThatRegistersTooOftenWaitsWhateverTheAddress() throws Exception {
        String known = newAddress();
        register(known, PASSWORD, "198.51.100.9").andExpect(status().isCreated());
        for (int i = 2; i <= 6; i++) {
            register(newAddress(), PASSWORD, "198.51.100.9").andExpect(status().isCreated());
        }

        for (String email : List.of(known, newAddress())) {
            String retryAfter = register(email, PASSWORD, "198.51.100.9")
                    .andExpect(status().isTooManyRequests())
                    .andExpect(jsonPath("$.code").value("RATE_LIMITED"))
                    .andReturn().getResponse().getHeader(HttpHeaders.RETRY_AFTER);
            assertThat(Integer.parseInt(retryAfter)).isBetween(3_500, 3_600);
        }
        register(newAddress(), PASSWORD, "198.51.100.10").andExpect(status().isCreated());
    }

    private static String newAddress() {
        return "limits-" + UUID.randomUUID() + "@example.com";
    }

    private List<Mail> mailsTo(String address) {
        return mails.stream().filter(mail -> mail.address().equals(address)).toList();
    }

    private ResultActions register(String email, String password, String clientIp) throws Exception {
        return mockMvc.perform(post("/api/v1/auth/register")
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("X-Parkio-Client-Ip", clientIp)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"email":"%s","password":"%s","locale":"en"}
                        """.formatted(email, password)));
    }

    private ResultActions ask(String request, String email) throws Exception {
        return send(request, """
                {"email":"%s","locale":"en"}
                """.formatted(email));
    }

    private ResultActions checkResetLink(String token) throws Exception {
        return send("reset-password/check", """
                {"token":"%s"}
                """.formatted(token));
    }

    private ResultActions verifyEmail(String token) throws Exception {
        return send("verify-email", """
                {"token":"%s"}
                """.formatted(token));
    }

    private ResultActions send(String request, String body) throws Exception {
        return mockMvc.perform(post("/api/v1/auth/" + request)
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    }
}
