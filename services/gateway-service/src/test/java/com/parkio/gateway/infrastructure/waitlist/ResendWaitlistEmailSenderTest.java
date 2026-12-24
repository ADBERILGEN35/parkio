package com.parkio.gateway.infrastructure.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withException;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withRawStatus;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gateway.application.waitlist.WaitlistEmailDeliveryException;
import com.parkio.gateway.application.waitlist.WaitlistEmailDeliveryException.Outcome;
import com.parkio.gateway.application.waitlist.WaitlistHasher;
import com.parkio.gateway.application.waitlist.WaitlistProperties;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetAddress;
import java.net.NoRouteToHostException;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.SSLHandshakeException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.test.web.client.ResponseCreator;
import org.springframework.web.client.RestClient;

/** What a failure of the provider says about the mail. */
class ResendWaitlistEmailSenderTest {

    /** With the client that production uses, because the exception is its own. */
    @Test
    void aRefusedConnectionSaysThatTheProviderIsAway() throws Exception {
        int nobodyListens;
        try (ServerSocket closed = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            nobodyListens = closed.getLocalPort();
        }

        assertThat(failureAt("http://127.0.0.1:" + nobodyListens)).isEqualTo(Outcome.PROVIDER_AWAY);
    }

    /** The provider took the mail, and the connection broke while it told so. */
    @Test
    void afterAnAnswerThatBreaksOffTheMailMayHaveGoneOut() throws Exception {
        try (ServerSocket provider = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            Thread.ofVirtual().start(() -> answerHalf(provider));

            assertThat(failureAt("http://127.0.0.1:" + provider.getLocalPort())).isEqualTo(Outcome.UNCLEAR);
        }
    }

    @Test
    void anotherEndBeforeTheRequestSaysThatTheProviderIsAwayToo() {
        assertThat(failureAfter(withException(new UnknownHostException()))).isEqualTo(Outcome.PROVIDER_AWAY);
        assertThat(failureAfter(withException(new NoRouteToHostException()))).isEqualTo(Outcome.PROVIDER_AWAY);
        assertThat(failureAfter(withException(new SSLHandshakeException("expired")))).isEqualTo(Outcome.PROVIDER_AWAY);
        assertThat(failureAfter(withException(new SocketTimeoutException()))).isEqualTo(Outcome.UNCLEAR);
    }

    @ParameterizedTest
    @CsvSource({
            "400, NOT_ACCEPTED", "422, NOT_ACCEPTED",
            "429, PROVIDER_AWAY", "503, PROVIDER_AWAY",
            "502, UNCLEAR", "504, UNCLEAR", "524, UNCLEAR",
            "401, FAILED", "403, FAILED", "500, FAILED"})
    void theStatusSaysWhatHappenedToTheMail(int status, Outcome outcome) {
        assertThat(failureAfter(withRawStatus(status))).isEqualTo(outcome);
    }

    private static void answerHalf(ServerSocket provider) {
        try (Socket connection = provider.accept()) {
            connection.getInputStream().read(new byte[64 * 1024]);
            connection.getOutputStream().write(
                    "HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\n{\"id\":".getBytes(StandardCharsets.US_ASCII));
        } catch (IOException ex) {
            throw new UncheckedIOException(ex);
        }
    }

    private static Outcome failureAt(String providerUrl) {
        return failure(new WaitlistRestClientConfig().waitlistRestClientBuilder(new ObjectMapper()), providerUrl);
    }

    private static Outcome failureAfter(ResponseCreator answer) {
        RestClient.Builder client = RestClient.builder();
        MockRestServiceServer.bindTo(client).build().expect(requestTo("https://provider.test/emails")).andRespond(answer);
        return failure(client, "https://provider.test");
    }

    private static Outcome failure(RestClient.Builder client, String providerUrl) {
        WaitlistProperties properties = new WaitlistProperties();
        properties.setHashSecret("test-only-waitlist-hash-secret-0123456789");
        properties.getEmail().setResendBaseUrl(providerUrl);
        properties.getEmail().setFrom("Parkio <info@example.test>");
        properties.getEmail().setResendApiKey("test-only");
        ResendWaitlistEmailSender sender =
                new ResendWaitlistEmailSender(client, properties, new WaitlistHasher(properties));
        return catchThrowableOfType(WaitlistEmailDeliveryException.class,
                () -> sender.sendConfirmation("person@example.test", "verify", "withdraw", "tr")).outcome();
    }
}
