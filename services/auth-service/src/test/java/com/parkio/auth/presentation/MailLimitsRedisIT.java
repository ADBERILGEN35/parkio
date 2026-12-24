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
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.mockito.Answers;
import org.mockito.stubbing.Answer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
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
        "parkio.auth.mail.hourly-limit=12",  // 8 for registrations, 10 with what is asked for unverified addresses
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

    @Autowired
    private JdbcTemplate jdbc;

    @MockitoBean
    private EmailVerificationSender verificationSender;

    @MockitoBean(answers = Answers.CALLS_REAL_METHODS)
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

    /**
     * Whoever knows an address can use up its mails, but not keep its owner from a reset: the last of them has a link
     * that works until the next mail can go out.
     */
    @Test
    void theLastLinkOfTheDayWorksUntilTheNextMailCanGoOut() throws Exception {
        String owner = verifiedAccount();
        for (int request = 1; request <= 3; request++) {
            ask("forgot-password", owner).andExpect(status().isOk());
            assertThat(lifeOfTheResetLinkOf(owner)).isBetween(Duration.ofMinutes(59), Duration.ofHours(1));
        }

        register(owner, OTHER_PASSWORD, "198.51.100.66").andExpect(status().isCreated());
        assertThat(mailsTo(owner)).as("a notice has no link, so it leaves the last place free").hasSize(4);
        ask("forgot-password", owner).andExpect(status().isOk());

        assertThat(mailsTo(owner)).hasSize(5);
        assertThat(lifeOfTheResetLinkOf(owner)).isBetween(Duration.ofHours(23), Duration.ofHours(24));
        String lastLink = mailsTo(owner).getLast().token();
        ask("forgot-password", owner).andExpect(status().isOk());
        assertThat(mailsTo(owner)).hasSize(5);
        checkResetLink(lastLink).andExpect(status().isNoContent());
    }

    @Test
    void noticesTakeTwoPlacesAtMost() throws Exception {
        String owner = verifiedAccount();

        for (int again = 1; again <= 5; again++) {
            register(owner, OTHER_PASSWORD, "198.51.100.66").andExpect(status().isCreated());
        }

        assertThat(mailsTo(owner).stream().filter(mail -> mail.token() == null)).hasSize(2);
        ask("forgot-password", owner).andExpect(status().isOk());
        checkResetLink(mailsTo(owner).getLast().token()).andExpect(status().isNoContent());
    }

    /** Another password ends every link that the address has, so the mail with the new one may be its sixth. */
    @Test
    void whoLosesTheLinksOfAnUnverifiedAccountGetsANewOneAboveTheFive() throws Exception {
        String email = accountWithFiveMails();

        register(email, OTHER_PASSWORD, "198.51.100.66").andExpect(status().isCreated());

        assertThat(mailsTo(email)).hasSize(6);
        String link = mailsTo(email).getLast().token();
        assertThat(lifeOfTheResetLinkOf(email)).isBetween(Duration.ofHours(23), Duration.ofHours(24));
        for (int again = 1; again <= 3; again++) {
            register(email, PASSWORD + again, "198.51.100.66").andExpect(status().isCreated());
            ask("forgot-password", email).andExpect(status().isOk());
            ask("resend-verification", email).andExpect(status().isAccepted());
        }
        assertThat(mailsTo(email)).hasSize(6);
        checkResetLink(link).andExpect(status().isNoContent());
    }

    /** The hour's limits over all addresses hold back that mail too. It must not cost the owner the rest of the day. */
    @Test
    void whoLostTheLinksWhileNoMailCouldGoOutAsksForOneAfterwards() throws Exception {
        String email = accountWithFiveMails();
        for (int i = 1; i <= 3; i++) {
            register(newAddress(), PASSWORD, "203.0.113." + i).andExpect(status().isCreated());
        }
        register(email, OTHER_PASSWORD, "198.51.100.66").andExpect(status().isCreated());
        assertThat(mails).as("mails of an hour once registrations send none").hasSize(8);

        redis.delete("auth:mail-count:v1:all");
        ask("forgot-password", email).andExpect(status().isOk());

        assertThat(mailsTo(email)).hasSize(6);
        checkResetLink(mailsTo(email).getLast().token()).andExpect(status().isNoContent());
    }

    /** Whoever makes up addresses can register them and then ask again for each. That must not cost the others a reset. */
    @Test
    void whoHasAnAccountGetsAResetHoweverManyAddressesSomebodyMakesUp() throws Exception {
        String owner = verifiedAccount();
        List<String> madeUp = new ArrayList<>();
        for (int i = 1; i <= 15; i++) {
            madeUp.add(newAddress());
            register(madeUp.getLast(), PASSWORD, "203.0.113." + i).andExpect(status().isCreated());
        }
        for (String email : madeUp) {
            ask("resend-verification", email).andExpect(status().isAccepted());
            ask("forgot-password", email).andExpect(status().isOk());
        }

        ask("forgot-password", owner).andExpect(status().isOk());

        assertThat(mailsTo(owner)).as("the confirmation of the address and the reset").hasSize(2);
        checkResetLink(mailsTo(owner).getLast().token()).andExpect(status().isNoContent());
    }

    @Test
    void aboveTheHourlyLimitsNobodyIsMailedAndEveryAnswerStaysTheSame() throws Exception {
        String owner = verifiedAccount();
        String known = newAddress();
        register(known, PASSWORD, "203.0.113.1").andExpect(status().isCreated());
        for (int i = 2; i <= 8; i++) {
            register(newAddress(), PASSWORD, "203.0.113." + i).andExpect(status().isCreated());
        }
        assertThat(mails).as("mails of an hour once registrations send none").hasSize(8);
        for (int again = 1; again <= 3; again++) {
            ask("resend-verification", known).andExpect(status().isAccepted());
        }
        assertThat(mails).as("once nobody without a verified address gets one").hasSize(10);
        for (int again = 1; again <= 3; again++) {
            ask("forgot-password", owner).andExpect(status().isOk());
        }
        assertThat(mails).as("mails to all addresses in an hour").hasSize(12);

        String late = newAddress();
        register(late, PASSWORD, "203.0.113.9").andExpect(status().isCreated());
        for (String email : List.of(owner, known, late, newAddress())) {
            ask("forgot-password", email).andExpect(status().isOk());
            ask("resend-verification", email).andExpect(status().isAccepted());
        }

        assertThat(mails).as("mails to all addresses in an hour").hasSize(12);
        verifyEmail(mailsTo(known).getLast().token()).andExpect(status().isOk());
        checkResetLink(mailsTo(owner).getLast().token()).andExpect(status().isNoContent());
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

    private String verifiedAccount() throws Exception {
        String email = newAddress();
        register(email, PASSWORD, "203.0.113.200").andExpect(status().isCreated());
        verifyEmail(mailsTo(email).getFirst().token()).andExpect(status().isOk());
        return email;
    }

    /** Not verified yet; each new link ended the one before. */
    private String accountWithFiveMails() throws Exception {
        String email = newAddress();
        register(email, PASSWORD, "203.0.113.200").andExpect(status().isCreated());
        for (int again = 1; again <= 4; again++) {
            ask("resend-verification", email).andExpect(status().isAccepted());
        }
        assertThat(mailsTo(email)).hasSize(5);
        return email;
    }

    private Duration lifeOfTheResetLinkOf(String email) {
        OffsetDateTime end = jdbc.queryForObject("""
                SELECT MAX(token.expires_at) FROM password_reset_tokens token
                JOIN auth_users account ON account.id = token.user_id
                WHERE account.email = ? AND token.consumed_at IS NULL
                """, OffsetDateTime.class, email);
        return Duration.between(Instant.now(), end);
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
