package com.parkio.auth.infrastructure.notification;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.jsonPath;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withException;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withServerError;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.parkio.auth.domain.EmailLocale;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.IOException;
import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.time.Duration;
import java.util.stream.Stream;
import javax.net.ssl.SSLHandshakeException;
import org.hamcrest.Matchers;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

@ExtendWith(OutputCaptureExtension.class)
class ResendEmailSenderTest {

    private static final String API_KEY = "re_test_secret_key";
    private static final String TOKEN = "raw-verification-token";
    private static final String TR_VERIFY_SUBJECT = "Parkio uygulama hesabınızı doğrulayın";
    private static final String TR_RESET_SUBJECT = "Parkio şifrenizi sıfırlayın";

    private SimpleMeterRegistry registry;
    private MockRestServiceServer server;
    private ResendEmailSender sender;
    private TransactionalEmailProperties properties;

    @BeforeEach
    void setUp() {
        registry = new SimpleMeterRegistry();
        properties = new TransactionalEmailProperties();
        properties.setProvider(TransactionalEmailProperties.Provider.RESEND);
        properties.setFrom("Parkio <verify@example.com>");
        properties.setReplyTo("support@example.com");
        properties.getResend().setApiKey(API_KEY);
        properties.getResend().setBaseUrl("https://api.resend.test");

        sender = createSender("https://app.example.com/verify-email", "https://app.example.com/reset-password");
    }

    private ResendEmailSender createSender(String verificationUrl, String resetUrl) {
        RestClient.Builder builder = RestClient.builder()
                .baseUrl(properties.getResend().getBaseUrl())
                .defaultHeader("Authorization", "Bearer " + API_KEY)
                .defaultHeader("Content-Type", MediaType.APPLICATION_JSON_VALUE);
        server = MockRestServiceServer.bindTo(builder).build();
        return new ResendEmailSender(builder.build(), properties, new EmailDeliveryMetrics(registry),
                verificationUrl, resetUrl);
    }

    @Test
    void sendsVerificationEmailInTurkishByDefault(CapturedOutput output) {
        String expectedKey = ResendEmailSender.idempotencyKey("email_verification", TOKEN);
        server.expect(requestTo("https://api.resend.test/emails"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(header("Authorization", "Bearer " + API_KEY))
                .andExpect(header("Idempotency-Key", expectedKey))
                .andExpect(jsonPath("$.from").value("Parkio <verify@example.com>"))
                .andExpect(jsonPath("$.to[0]").value("user@example.com"))
                .andExpect(jsonPath("$.reply_to").value("support@example.com"))
                .andExpect(jsonPath("$.subject").value(TR_VERIFY_SUBJECT))
                .andExpect(jsonPath("$.text").value(Matchers.containsString("verify-email?token=" + TOKEN)))
                .andExpect(jsonPath("$.text").value(Matchers.containsString("lang=tr")))
                .andExpect(jsonPath("$.text").value(Matchers.not(Matchers.containsString(
                        "\n\nVerification token:\n" + TOKEN))))
                .andExpect(jsonPath("$.html").value(Matchers.not(Matchers.containsString("{{"))))
                .andExpect(jsonPath("$.html").value(Matchers.containsString("Uygulama hesabını doğrula")))
                .andExpect(jsonPath("$.html").value(Matchers.containsString(AuthTransactionalEmailTemplates.LOGO_URL)))
                .andExpect(jsonPath("$.html").value(Matchers.containsString(AuthTransactionalEmailTemplates.BRAND_BLUE)))
                .andExpect(jsonPath("$.html").value(Matchers.containsString("bekleme listesi kaydı değildir")))
                .andRespond(withSuccess("{\"id\":\"email_123\"}", MediaType.APPLICATION_JSON));

        sender.sendVerificationLink("user@example.com", TOKEN);

        server.verify();
        assertThat(registry.counter("email_sent").count()).isEqualTo(1.0);
        assertThat(registry.counter("email_verification_sent").count()).isEqualTo(1.0);
        assertThat(registry.counter("email_failed").count()).isZero();
        assertThat(output).doesNotContain(TOKEN).doesNotContain(API_KEY);
        assertThat(expectedKey).startsWith("auth/email_verification/");
        assertThat(expectedKey.length()).isLessThanOrEqualTo(256);
    }

    @Test
    void sendsVerificationEmailInEnglishWhenRequested() {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andExpect(header("Idempotency-Key", ResendEmailSender.idempotencyKey("email_verification", TOKEN)))
                .andExpect(jsonPath("$.subject").value("Verify your Parkio application account"))
                .andExpect(jsonPath("$.html").value(Matchers.containsString("Verify application account")))
                .andExpect(jsonPath("$.html").value(Matchers.containsString("not a waitlist signup")))
                .andExpect(jsonPath("$.text").value(Matchers.containsString("verify-email?token=" + TOKEN)))
                .andExpect(jsonPath("$.text").value(Matchers.containsString("lang=en")))
                .andRespond(withSuccess("{\"id\":\"email_en\"}", MediaType.APPLICATION_JSON));

        sender.sendVerificationLink("user@example.com", TOKEN, EmailLocale.EN);

        server.verify();
    }

    @Test
    void sendsPasswordResetInTurkishByDefault() {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andExpect(header("Idempotency-Key", ResendEmailSender.idempotencyKey("password_reset", TOKEN)))
                .andExpect(jsonPath("$.subject").value(TR_RESET_SUBJECT))
                .andExpect(jsonPath("$.html").value(Matchers.containsString("Şifreyi sıfırla")))
                .andExpect(jsonPath("$.text").value(Matchers.containsString("reset-password?token=" + TOKEN)))
                .andRespond(withSuccess("{\"id\":\"email_reset_tr\"}", MediaType.APPLICATION_JSON));

        sender.sendResetLink("user@example.com", TOKEN);

        server.verify();
    }

    @Test
    void sendsPasswordResetInEnglishWhenRequested() {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andExpect(jsonPath("$.subject").value("Reset your Parkio password"))
                .andExpect(jsonPath("$.html").value(Matchers.containsString("Reset password")))
                .andRespond(withSuccess("{\"id\":\"email_reset_en\"}", MediaType.APPLICATION_JSON));

        sender.sendResetLink("user@example.com", TOKEN, EmailLocale.EN);

        server.verify();
    }

    @Test
    void unsupportedLocaleFallsBackToTurkishVerification() {
        EmailLocale locale = EmailLocale.fromNullable("fr");
        assertThat(locale).isEqualTo(EmailLocale.TR);

        server.expect(requestTo("https://api.resend.test/emails"))
                .andExpect(jsonPath("$.subject").value(TR_VERIFY_SUBJECT))
                .andRespond(withSuccess("{\"id\":\"email_fallback\"}", MediaType.APPLICATION_JSON));

        sender.sendVerificationLink("user@example.com", TOKEN, locale);

        server.verify();
    }

    @Test
    void preservesTokenEncodingAndEscapesAmpersandInHtml() {
        sender = createSender(
                "https://app.example.com/verify-email?lang=tr",
                "https://app.example.com/reset-password");
        String tokenWithAmp = "tok&en";

        server.expect(requestTo("https://api.resend.test/emails"))
                .andExpect(jsonPath("$.text").value(Matchers.containsString("token=tok%26en")))
                .andExpect(jsonPath("$.html").value(Matchers.containsString("token=tok%26en")))
                .andExpect(jsonPath("$.html").value(Matchers.containsString("&amp;token=")))
                .andExpect(jsonPath("$.html").value(Matchers.not(Matchers.containsString("?lang=tr&token="))))
                .andRespond(withSuccess("{\"id\":\"email_escape\"}", MediaType.APPLICATION_JSON));

        sender.sendVerificationLink("user@example.com", tokenWithAmp, EmailLocale.EN);

        server.verify();
    }

    @Test
    void skipsResendForPriv001aSyntheticEmailWithoutCallingProvider(CapturedOutput output) {
        String synthetic = "priv001a-20260830120000abcd@priv001a.parkio.invalid";

        sender.sendVerificationLink(synthetic, TOKEN, EmailLocale.EN);

        server.verify(); // no expectations → no HTTP calls
        assertThat(registry.counter("email_sent").count()).isZero();
        assertThat(registry.counter("email_verification_sent").count()).isEqualTo(1.0);
        assertThat(registry.counter("email_failed").count()).isZero();
        assertThat(output).doesNotContain(TOKEN).doesNotContain(API_KEY).doesNotContain(synthetic);
        assertThat(ResendEmailSender.isPriv001aSyntheticEmail(synthetic)).isTrue();
        assertThat(ResendEmailSender.isPriv001aSyntheticEmail("user@gmail.com")).isFalse();
        assertThat(ResendEmailSender.isPriv001aSyntheticEmail("priv001a-abc@evil.priv001a.parkio.invalid"))
                .isFalse();
    }

    @Test
    void skipsPasswordResetResendForPriv001aSyntheticEmail() {
        String synthetic = "priv001a-20260830120000abcd@priv001a.parkio.invalid";

        sender.sendResetLink(synthetic, TOKEN, EmailLocale.EN);

        server.verify();
        assertThat(registry.counter("email_sent").count()).isZero();
        assertThat(registry.counter("email_failed").count()).isZero();
    }

    @Test
    void recordsFailureWithoutLeakingTokenOrApiKey(CapturedOutput output) {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andRespond(withServerError());

        assertThatThrownBy(() -> sender.sendResetLink("user@example.com", TOKEN))
                .isInstanceOf(EmailDeliveryException.class)
                .hasMessageContaining("provider_5xx");

        server.verify();
        assertThat(registry.counter("email_sent").count()).isZero();
        assertThat(registry.counter("email_failed").count()).isEqualTo(1.0);
        assertThat(registry.counter("email_verification_sent").count()).isZero();
        assertThat(output).doesNotContain(TOKEN).doesNotContain(API_KEY);
        assertThat(output.getOut() + output.getErr()).contains("provider_5xx");
    }

    @Test
    void mapsUnauthorizedRejectionWithoutLeakingSecrets(CapturedOutput output) {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andRespond(withStatus(HttpStatus.UNAUTHORIZED));

        assertThatThrownBy(() -> sender.sendVerificationLink("user@example.com", TOKEN))
                .isInstanceOf(EmailDeliveryException.class)
                .hasMessageContaining("401")
                .hasMessageContaining("auth");

        server.verify();
        assertThat(registry.counter("email_failed").count()).isEqualTo(1.0);
        assertThat(registry.counter("email_verification_sent").count()).isZero();
        assertThat(output).doesNotContain(TOKEN).doesNotContain(API_KEY);
    }

    @Test
    void mapsForbiddenRejectionAsAuthClass(CapturedOutput output) {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andRespond(withStatus(HttpStatus.FORBIDDEN));

        assertThatThrownBy(() -> sender.sendVerificationLink("user@example.com", TOKEN))
                .isInstanceOf(EmailDeliveryException.class)
                .hasMessageContaining("403")
                .hasMessageContaining("auth");

        assertThat(registry.counter("email_failed").count()).isEqualTo(1.0);
        assertThat(output).doesNotContain(TOKEN).doesNotContain(API_KEY);
    }

    @Test
    void mapsRateLimitRejection(CapturedOutput output) {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andRespond(withStatus(HttpStatus.TOO_MANY_REQUESTS));

        assertThatThrownBy(() -> sender.sendVerificationLink("user@example.com", TOKEN))
                .isInstanceOf(EmailDeliveryException.class)
                .hasMessageContaining("429")
                .hasMessageContaining("rate_limited");

        assertThat(registry.counter("email_failed").count()).isEqualTo(1.0);
        assertThat(output).doesNotContain(TOKEN).doesNotContain(API_KEY);
    }

    @Test
    void mapsNetworkTimeoutWithoutRetry(CapturedOutput output) {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andRespond(withException(new SocketTimeoutException("Read timed out")));

        assertThatThrownBy(() -> sender.sendVerificationLink("user@example.com", TOKEN))
                .isInstanceOfSatisfying(EmailDeliveryException.class,
                        // No answer was read, so the provider may still have taken the message.
                        failure -> assertThat(failure.nothingWentOut()).isFalse())
                .hasMessageContaining("delivery failed");

        server.verify();
        assertThat(registry.counter("email_sent").count()).isZero();
        assertThat(registry.counter("email_failed").count()).isEqualTo(1.0);
        assertThat(registry.counter("email_verification_sent").count()).isZero();
        assertThat(output).doesNotContain(TOKEN).doesNotContain(API_KEY);
        // RestClient wraps transport timeouts as ResourceAccessException; we log that
        // simple class name only (never nested messages that might carry URLs).
        assertThat(output.getOut() + output.getErr()).contains("ResourceAccessException");
    }

    /** An error status is the provider's own answer that it did not take the message. */
    @ParameterizedTest(name = "status {0} is a refusal")
    @ValueSource(ints = {400, 401, 403, 422, 429, 500, 503})
    void anErrorStatusSaysTheMessageWasNotTaken(int status) {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andRespond(withStatus(HttpStatusCode.valueOf(status)));

        assertThatThrownBy(() -> sender.sendResetLink("user@example.com", TOKEN))
                .isInstanceOfSatisfying(EmailDeliveryException.class,
                        failure -> assertThat(failure.nothingWentOut()).isTrue());
    }

    /** A proxy in front of the provider sends these without knowing whether the provider took the message. */
    @ParameterizedTest(name = "status {0} leaves open whether the message went out")
    @ValueSource(ints = {502, 504, 524})
    void aProxyStatusDoesNotSayTheMessageWasNotTaken(int status) {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andRespond(withStatus(HttpStatusCode.valueOf(status)));

        assertThatThrownBy(() -> sender.sendResetLink("user@example.com", TOKEN))
                .isInstanceOfSatisfying(EmailDeliveryException.class,
                        failure -> assertThat(failure.nothingWentOut()).isFalse())
                .hasMessageContaining(String.valueOf(status));

        server.verify();
        assertThat(registry.counter("email_sent").count()).isZero();
        assertThat(registry.counter("email_failed").count()).isEqualTo(1.0);
    }

    @ParameterizedTest
    @CsvSource({"false, password_reset, Reset your Parkio password",
            "true, finish_registration, Finish your Parkio registration: choose a password"})
    void theLastLinkForNowIsTheSameMailWithALongerLife(boolean finishRegistration, String template, String subject) {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andExpect(header("Idempotency-Key", ResendEmailSender.idempotencyKey(template, TOKEN)))
                .andExpect(jsonPath("$.subject").value(subject))
                .andExpect(jsonPath("$.text", Matchers.containsString("token=" + TOKEN)))
                .andExpect(jsonPath("$.text", Matchers.containsString("works for 23 hours")))
                .andRespond(withSuccess());

        sender.sendLastLinkForNow("user@example.com", TOKEN, EmailLocale.EN, finishRegistration, Duration.ofHours(23));

        server.verify();
    }

    static Stream<IOException> noConnection() {
        return Stream.of(
                new ConnectException("Connection refused"),
                new UnknownHostException("api.resend.test"),
                new NoRouteToHostException("No route to host"),
                new SSLHandshakeException("certificate has expired"));
    }

    /** The request never left, so the mail must not take a place in the limits: an outage would use them up. */
    @ParameterizedTest
    @MethodSource("noConnection")
    void withoutAConnectionNothingWentOut(IOException failure) {
        server.expect(requestTo("https://api.resend.test/emails")).andRespond(withException(failure));

        assertThatThrownBy(() -> sender.sendResetLink("user@example.com", TOKEN))
                .isInstanceOfSatisfying(EmailDeliveryException.class,
                        thrown -> assertThat(thrown.nothingWentOut()).isTrue())
                .hasRootCause(failure);

        assertThat(registry.counter("email_failed").count()).isEqualTo(1.0);
    }

    @Test
    void aBrokenConnectionDoesNotSayTheMessageWasNotTaken() {
        server.expect(requestTo("https://api.resend.test/emails"))
                .andRespond(withException(new SocketException("Connection reset")));

        assertThatThrownBy(() -> sender.sendResetLink("user@example.com", TOKEN))
                .isInstanceOfSatisfying(EmailDeliveryException.class,
                        failure -> assertThat(failure.nothingWentOut()).isFalse());

        server.verify();
        assertThat(registry.counter("email_failed").count()).isEqualTo(1.0);
    }

    @Test
    void idempotencyKeyIsStableForSameTemplateRecipientAndToken() {
        String first = ResendEmailSender.idempotencyKey("email_verification", TOKEN);
        String second = ResendEmailSender.idempotencyKey("email_verification", TOKEN);
        String otherToken = ResendEmailSender.idempotencyKey("email_verification", TOKEN + "-b");

        assertThat(first).isEqualTo(second);
        assertThat(first).isNotEqualTo(otherToken);
        assertThat(first).doesNotContain(TOKEN);
    }
}
